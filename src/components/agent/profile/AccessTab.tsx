'use client';

import { instantSave } from '@/lib/instant-save';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ADVANCED_ANCHOR } from '@/lib/agent-profile';
import { AccessFieldsSkeleton, AccessColumns } from './ProfileLoading';
import { draftAfterSave } from './profile-state';
import { InboxPowersNote } from '@/components/agent/InboxPowersNote';
import Link from 'next/link';
import { FileText, KeyRound, Network, Plug, Server, ShieldCheck, SlidersHorizontal, Users } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useCompanyServerConnected } from '@/lib/use-ai-hub';
import { hasPermission, permissionLabel } from '@/lib/access-control';
import { invalidateTables, setReadData, useRead } from '@/lib/query-cache';
import { allGroupsRead } from '@/lib/reads';
import { agentAccessRead, agentPowersRead, agentTreeRead } from '@/lib/agent-access-reads';
import {
  agentHostMove, audienceFromLists, audienceLists, isLivePowerKey, keyEditMode, orchestratorChoices, pickIncludes, powersCountWords, worksForWords,
} from '@/lib/agent-access-ui';
import { groupTargetLabel } from '@/lib/groups';
import { workspaceApi, type AgentDetail } from '@/lib/agent-workspace';
import { RUNTIME_MODEL_PATTERN } from '@/lib/ai-server';
import type { AgentAccessView } from '@/lib/api/agent-hierarchy';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Card, CardRow } from '@/components/ui/Card';
import { ShowMore } from '@/components/ui/ShowMore';
import { EmptyState } from '@/components/ui/EmptyState';
import { Pill } from '@/components/ui/Pill';
import { AutoSave } from '@/components/ui/AutoSave';
import { SaveBar } from '@/components/ui/SaveBar';
import { Select } from '@/components/ui/inputs/Select';
import { MultiSelect } from '@/components/ui/inputs/MultiSelect';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { UndoLine } from '@/components/ui/UndoLine';
import { toast } from '@/components/ui/Toast';
import { Bone, Skeleton } from '@/components/projects/TabLayout';
import { DEMO_NOTICE } from '@/components/agent/profile/LimitsPanel';
import { canEditOwnAssistantKey } from '@/lib/developers-settings';
import { AgentKeysCard, type KeyPowers } from '@/components/agent/profile/AgentKeysCard';
import { AgentPowersPanel } from '@/components/agent/profile/AgentPowersPanel';
import { ToolProfileCard } from '@/components/agent/profile/ToolProfileCard';
import { AccessControlModal } from '@/components/team/AccessControlModal';

/**
 * An agent's access, in the three places people look for it:
 * - abilities: what it may do (its powers and its keys' scopes, edited one
 *   key at a time) and its permissions;
 * - people: who it works for (its orchestrator), who can use it (Everyone,
 *   roles, groups or people, with an Except list) and who manages it;
 * - advanced: where it runs, its keys and how a host connects.
 * Reads GET /api/workspace/agents/{id}/access and /powers; writes PUT
 * on the same. Connection instructions and the agent's own brief mount
 * only when requested, including through a direct link.
 */

const ROLE_OPTIONS = [
  { value: 'role:owner', label: 'Owners' },
  { value: 'role:admin', label: 'Admins' },
  { value: 'role:member', label: 'Members' },
  { value: 'role:guest', label: 'Guests' },
];

function demoStops(isDemoMode: boolean): boolean {
  if (isDemoMode) toast('info', DEMO_NOTICE);
  return isDemoMode;
}

type ReportDirty = (dirty: boolean) => void;

function useReportDirty(report: ReportDirty | undefined, dirty: boolean) {
  useEffect(() => { report?.(dirty); }, [report, dirty]);
}

export function AccessTab({ part, detail, keyPowers, suspended, managedBy, status, onAudienceDirty, onModelDirty, connect, reads, advancedOpen = false, technicalAnchor }: {
  part: 'abilities' | 'people' | 'advanced';
  detail: AgentDetail;
  keyPowers: KeyPowers;
  suspended: boolean;
  /** Its owners and the way to change them (the profile's owners row). */
  managedBy?: ReactNode;
  status?: ReactNode;
  onAudienceDirty?: ReportDirty;
  onModelDirty?: ReportDirty;
  /** How its host connects (the snippets), under its keys. */
  connect?: ReactNode;
  /** What it reads (its AGENTS.md). */
  reads?: ReactNode;
  /** Open the host instructions (an old ?tab=connect link). */
  advancedOpen?: boolean;
  technicalAnchor?: string | null;
}) {
  const { isDemoMode } = useDemo();
  const agentId = detail.agent.id;
  const name = detail.agent.name;
  const personal = !!detail.agent.delegate_of;
  const access = useRead(personal || part !== 'people' ? null : agentAccessRead(agentId, isDemoMode));
  useEffect(() => {
    if (!access.data) onAudienceDirty?.(false);
  }, [access.data, onAudienceDirty]);
  const powers = useRead(part !== 'people' && detail.keys !== undefined && !personal ? agentPowersRead(agentId, isDemoMode) : null);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const powerKeys = powers.data?.agent_id === agentId && !powers.data.personal
    ? powers.data.live_keys : [];
  const editMode = keyEditMode(powerKeys.length, keyPowers.edit, suspended);
  const selected = editMode !== 'none' && powerKeys.find(key => key.id === editingKey);
  const { team } = useApp();
  const { access: viewer } = useAuth();
  // Exceptions (Deny too) and what every agent gets by default: the Roles & permissions editor for agents, for who manages access (the server's rule).
  const canManageAccess = !isDemoMode && (viewer?.role === 'owner' || hasPermission(viewer, 'access.manage'));
  const [permissionsOpen, setPermissionsOpen] = useState(false);
  const ownKeys = keyPowers.edit && canEditOwnAssistantKey(viewer, detail.agent.delegate_of)
    && team.some(member => member.id === agentId && member.role === 'agent');
  const [now] = useState(() => Date.now());
  const hostMove = agentHostMove(detail.keys ?? [], now);
  // On its own, not inside "What it may do": that card needs its keys, this needs only the right to manage access.
  const permissionsCard = canManageAccess ? (
    <Card
      title="Agent permissions"
      icon={<SlidersHorizontal />}
      id="access-permissions"
      action={<Button size="sm" variant="secondary" onClick={() => setPermissionsOpen(true)}>Manage permissions</Button>}
    >
      <p className="text-xs text-zinc-400">{ownKeys
        ? `Choose Allow or Deny for ${name} under One agent. Update its key too when granting a permission.`
        : `Set exceptions for ${name} or change the default permissions for all agents.`}</p>
    </Card>
  ) : null;
  const permissionsModal = canManageAccess ? (
    <AccessControlModal kind="agents" isOpen={permissionsOpen} onClose={() => setPermissionsOpen(false)} team={team} initialMemberId={agentId} />
  ) : null;

  const keyEditor = !personal && selected && powers.data && (
    <AgentPowersPanel key={selected.id} connection={selected} agentName={name} powers={powers.data} onClose={() => setEditingKey(null)} />
  );

  if (part === 'abilities') return (
    <>
      {!personal && detail.keys !== undefined && (
        <Card
          title="What it may do"
          icon={<KeyRound />}
          id="access-powers"
          afterTitle={powers.data && powers.data.live_keys.length > 1 ? <Pill tone="info" dot>Separate keys</Pill> : undefined}
          action={editMode === 'single' ? <Button size="sm" variant="secondary" onClick={() => setEditingKey(powerKeys[0].id)}>Edit access</Button> : undefined}
        >
          {powers.loading && !powers.data ? (
            <Skeleton label="Loading what it may do" className="space-y-2"><Bone className="h-4 w-40" /><Bone className="h-4 w-full" /></Skeleton>
          ) : !powers.data ? (
            <EmptyState variant="error" compact title="Could not load what it may do" onRetry={powers.reload} />
          ) : (
            <PowersSummary editEach={editMode === 'each'} scopes={powers.data.scopes} keys={powers.data.live_keys} outOfStep={powers.data.out_of_step} name={name} />
          )}
        </Card>
      )}
      {permissionsCard}
      {keyEditor}
      {permissionsModal}
    </>
  );

  if (part === 'people') return personal ? (
    <Card title="Who it works for" icon={<Users />} id="access-person">
      <p className="text-sm text-zinc-300">
        Only {detail.person?.name || 'the person this assistant belongs to'} can use this assistant.
      </p>
    </Card>
  ) : (
    <AccessColumns
      main={<>
        {access.loading && !access.data ? <AccessFieldsSkeleton />
          : !access.data ? <EmptyState variant="error" title="Could not load who can use it" description="Try again in a moment." onRetry={access.reload} framed />
          : <WhoCanUseCard key={String(access.data.can_manage)} onDirtyChange={onAudienceDirty} access={access.data} />}
        <Card title="Managed by" icon={<ShieldCheck />} id="access-managers" description="They change its setup, get its questions and approve what it asks for.">
          {managedBy}
        </Card>
      </>}
      side={access.data && <WorksForCard access={access.data} />}
    />
  );

  const canMove = !isDemoMode && viewer?.role === 'owner';
  const keysCard = <AgentKeysCard detail={detail} powers={keyPowers} suspended={suspended} onEditAccess={!personal && editMode === 'each' ? setEditingKey : undefined} />;
  // The comparison makes the first card tall, so its keys sit beside it and nothing is left empty.
  const keysBeside = !!connect && !personal && canMove && detail.agent.runtime_hosted !== true;

  return (
    <div id={ADVANCED_ANCHOR} className="scroll-mt-6 space-y-6">
      {status}
      <CardRow className={connect ? 'lg:grid-cols-2' : ''}>
        {personal
          ? <AssistantRunsOnCard onDirtyChange={onModelDirty} agentId={agentId} model={detail.agent.runtime_model ?? null} canChange={canMove} />
          : <WhereItRunsCard onDirtyChange={onModelDirty} agentId={agentId} name={name} runtimeHosted={detail.agent.runtime_hosted === true} model={detail.agent.runtime_model ?? null} canChange={canMove}
            // Its first connection opens chat too, as hiring it there does.
            opensChat={detail.chat?.on === false && detail.chat.can_change && detail.keys?.length === 0}
            connected={(detail.keys ?? []).some((key) => isLivePowerKey(key, now))}
            {...hostMove} blocked={detail.host_move_blocked || hostMove.blocked} />}
        {connect && (
          <div className="flex flex-col gap-6 [&>:last-child]:flex-1">
            <ToolProfileCard agentId={agentId} name={name} />
            {keysBeside && keysCard}
          </div>
        )}
      </CardRow>
      {!keysBeside && keysCard}
      {connect && (
        <CardRow className={reads ? 'has-[[aria-expanded=true]]:items-start lg:grid-cols-2' : ''}>
          <AccessDetails
            id="cn-host"
            title="Connect a host"
            icon={<Plug />}
            description="Use an agent key to run this agent outside your AI server."
            action="setup"
            defaultOpen={advancedOpen || technicalAnchor === 'cn-host'}
          >
            {connect}
          </AccessDetails>
          {reads && (
            <AccessDetails
              id="cn-pack"
              title="What it reads"
              icon={<FileText />}
              description="Preview the rules, settings and project context this agent receives in AGENTS.md."
              action="instructions"
              defaultOpen={technicalAnchor === 'cn-pack'}
            >
              {reads}
            </AccessDetails>
          )}
        </CardRow>
      )}
      {keyEditor}
    </div>
  );
}

function AccessDetails({ id, title, icon, description, action, defaultOpen, children }: {
  id: string;
  title: string;
  icon: ReactNode;
  description: string;
  action: string;
  defaultOpen: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [linked, setLinked] = useState(defaultOpen);
  if (linked !== defaultOpen) {
    setLinked(defaultOpen);
    if (defaultOpen) setOpen(true);
  }
  return (
    <Card
      id={id}
      title={title}
      icon={icon}
      action={(
        <Button size="sm" variant="secondary" aria-expanded={open} aria-controls={`${id}-details`} onClick={() => setOpen(!open)}>
          {open ? 'Hide' : 'Show'} {action}
        </Button>
      )}
    >
      <p className="text-xs text-zinc-400">{description}</p>
      <div id={`${id}-details`} hidden={!open} className="mt-4">{open && children}</div>
    </Card>
  );
}

function PowersSummary({ scopes, keys, outOfStep, name, editEach }: { editEach: boolean; scopes: string[]; keys: { scopes: string[] }[]; outOfStep: boolean; name: string }) {
  const [limit, setLimit] = useState(8);
  const liveKeys = keys.length;
  if (liveKeys === 0 && scopes.length === 0) {
    return <p className="text-sm text-zinc-400">Nothing yet. Make a key and choose what {name} may do.</p>;
  }
  const labels = scopes.map(permissionLabel);
  const shown = labels.slice(0, limit);
  return (
    <div className="space-y-2">
      <p className="text-sm text-zinc-200">
        {powersCountWords(scopes.length)}{outOfStep ? ' across its permissions and keys' : liveKeys > 1 ? `, on each of its ${liveKeys} keys` : liveKeys === 1 ? ', through its key' : ''}.
        {liveKeys === 0 && ' It has no working key, so none of it works yet.'}
      </p>
      <InboxPowersNote scopes={scopes} liveKeys={keys} saved />
      {editEach && <p className="text-xs text-zinc-400">Its keys differ. Edit each one in Settings.</p>}
      {outOfStep && <p className="text-xs text-zinc-400">This summary includes permissions that some keys do not have.</p>}
      <p className="text-xs leading-relaxed text-zinc-400">{shown.join(', ')}</p>
      <ShowMore shown={shown.length} total={labels.length} step={8} noun="permissions" onMore={() => setLimit(limit + 8)} />
    </div>
  );
}

/** Its orchestrator: picked at once, with Undo in place; the one line says what that means. */
function WorksForCard({ access }: { access: AgentAccessView }) {
  const { isDemoMode } = useDemo();
  const tree = useRead(access.can_manage ? agentTreeRead(isDemoMode) : null);
  const [moved, setMoved] = useState<{ from: string | null; to: string | null } | null>(null);
  const read = agentAccessRead(access.agent_id, isDemoMode);
  const choices = useMemo(() => orchestratorChoices((tree.data?.agents ?? []).map((a) => ({ ...a, personal: false })), access.agent_id), [tree.data, access.agent_id]);
  const options = [
    { value: '', label: 'No one: it is at the top' },
    ...choices.map((a) => ({ value: a.id, label: a.name })),
    // The saved one stays pickable while the chart loads.
    ...(access.orchestrator && !choices.some((a) => a.id === access.orchestrator!.id) ? [{ value: access.orchestrator.id, label: access.orchestrator.name }] : []),
  ];

  const save = async (patch: Partial<Pick<AgentAccessView, 'orchestrator_id' | 'reachable_directly' | 'ask_first' | 'ask_people_directly'>>, undo?: { from: string | null; to: string | null }) => {
    if (demoStops(isDemoMode)) {
      setReadData(read, (current) => (current ? { ...current, ...patch, orchestrator: patch.orchestrator_id === undefined ? current.orchestrator : patch.orchestrator_id ? { id: patch.orchestrator_id, name: options.find((o) => o.value === patch.orchestrator_id)?.label ?? '' } : null } : current!));
      if (undo) setMoved(undo);
      return;
    }
    setMoved(undo ?? null);
    const named = (id: string | null) => (id ? { id, name: options.find((o) => o.value === id)?.label ?? '' } : null);
    try {
      await instantSave({
        read,
        apply: (view: AgentAccessView, change: typeof patch) => (view && {
          ...view, ...change, ...(change.orchestrator_id === undefined ? {} : { orchestrator: named(change.orchestrator_id) }),
        }),
        send: (change) => workspaceApi<AgentAccessView>(`/api/workspace/agents/${encodeURIComponent(access.agent_id)}/access`, { method: 'PUT', body: change }),
        merge: (first, second) => ({ ...first, ...second }),
        tables: ['team_members'],
      }, patch);
    } catch (error) {
      if (undo) setMoved(null);
      toast('error', error instanceof Error ? error.message : 'Could not save');
    }
  };

  const orchestratorName = access.orchestrator?.name ?? null;
  return (
    <Card fill title="Works for" icon={<Network />} id="access-works-for" className="lg:grow">
      <div className="space-y-4">
        {access.can_manage ? (
          <Select
            label="Orchestrator"
            value={access.orchestrator_id ?? ''}
            onChange={(value) => void save({ orchestrator_id: value || null }, { from: access.orchestrator_id, to: value || null })}
            options={options}
            searchable={options.length > 8}
            placeholder="No one: it is at the top"
          />
        ) : (
          <p className="text-sm text-zinc-200">{orchestratorName ? <>Works for <span className="font-medium">{orchestratorName}</span> (orchestrator)</> : 'Works for no one: it is at the top.'}</p>
        )}
        <p className="text-xs text-zinc-400">{worksForWords(access.name, orchestratorName, access.reports.length)}</p>
        {moved && (
          <UndoLine onUndo={() => void save({ orchestrator_id: moved.from })}>
            {moved.to ? `Now works for ${options.find((o) => o.value === moved.to)?.label ?? 'its new orchestrator'}.` : 'Now at the top.'}
          </UndoLine>
        )}
        {access.reports.length > 0 && (
          <p className="text-sm text-zinc-300">
            Directs{' '}
            {access.reports.map((report, index) => (
              <span key={report.id}>
                {index > 0 && (index === access.reports.length - 1 ? ' and ' : ', ')}
                <Link href={`/ai/agents/${report.id}`} className="font-medium text-brand-300 hover:text-brand-200">{report.name}</Link>
              </span>
            ))}
            .
          </p>
        )}
        {access.orchestrator && (
          <Toggle
            checked={!access.reachable_directly}
            onChange={(only) => void save({ reachable_directly: !only })}
            disabled={!access.can_manage}
            label={`Only through ${access.orchestrator.name}`}
            description={`People hand ${access.name} work by asking ${access.orchestrator.name}, never directly.`}
            size="sm"
          />
        )}
        {access.orchestrator && (
          <Toggle
            checked={access.ask_people_directly}
            onChange={(direct) => void save({ ask_people_directly: direct })}
            disabled={!access.can_manage}
            label="Asks people directly"
            description={`Off: ${access.name} brings its questions to ${access.orchestrator.name} first, who asks a person only when it has to.`}
            size="sm"
          />
        )}
        <Toggle
          checked={access.ask_first}
          onChange={(ask) => void save({ ask_first: ask })}
          disabled={!access.can_manage}
          label="Managers approve work from others"
          description={`Before ${access.name} takes work from someone who does not manage it, its managers approve once.`}
          size="sm"
        />
      </div>
    </Card>
  );
}

/** Apply the whole audience explicitly. Clearing the last inclusion grants access to everyone. */
function WhoCanUseCard({ access, onDirtyChange }: { access: AgentAccessView; onDirtyChange?: ReportDirty }) {
  const { isDemoMode } = useDemo();
  const { team } = useApp();
  const groups = useRead(allGroupsRead(isDemoMode)).data ?? [];
  // Everyone is no include at all (an empty list); the picker shows it as Everyone.
  const saved = useMemo(() => {
    const lists = audienceLists(access.audience);
    return { include: lists.include.filter((v) => v !== 'everyone'), exclude: lists.exclude };
  }, [access.audience]);
  const [draft, setDraft] = useState<{ include: string[]; exclude: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const value = draft ?? saved;
  const dirty = !!draft && (JSON.stringify(draft.include) !== JSON.stringify(saved.include) || JSON.stringify(draft.exclude) !== JSON.stringify(saved.exclude));
  useReportDirty(onDirtyChange, access.can_manage && (dirty || busy));
  const read = agentAccessRead(access.agent_id, isDemoMode);
  const people = team.filter((m) => m.role !== 'agent' && m.status !== 'suspended').sort((a, b) => a.name.localeCompare(b.name));
  const subjects = [
    ...ROLE_OPTIONS,
    ...groups.map((g) => ({ value: `group:${g.id}`, label: groupTargetLabel(g.name) })),
    ...people.map((p) => ({ value: `member:${p.id}`, label: p.name })),
  ];
  // A saved subject the lists do not hold any more (a suspended person) stays named.
  const named = new Map(access.audience.map((e) => [e.kind === 'everyone' ? 'everyone' : `${e.kind}:${e.ref}`, e.name]));
  const withSaved = (list: { value: string; label: string }[], values: string[]) => [
    ...list, ...values.filter((v) => v !== 'everyone' && !list.some((o) => o.value === v)).map((v) => ({ value: v, label: named.get(v) ?? 'Someone' })),
  ];

  const save = async () => {
    if (!access.can_manage || !dirty || busy) return;
    const audience = audienceFromLists(value.include, value.exclude);
    if (demoStops(isDemoMode)) { setDraft(null); return; }
    setBusy(true);
    try {
      const next = await workspaceApi<AgentAccessView>(`/api/workspace/agents/${encodeURIComponent(access.agent_id)}/access`, { method: 'PUT', body: { audience: audience.map(({ kind, ref, effect }) => ({ kind, ...(ref ? { ref } : {}), effect })) } });
      setReadData(read, () => next);
      setDraft(current => draftAfterSave(current, draft));
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title="Who can use it"
      icon={<Users />}
      id="access-audience"
      afterTitle={<span className="text-xs font-normal text-zinc-400">{access.people_words}</span>}
      bodyClassName="px-4 lg:px-5"
    >
      <div className="space-y-4 pb-4 lg:pb-5">
        {access.can_manage ? (
          <div className="grid items-end gap-4 sm:grid-cols-2">
            <MultiSelect
              label="Can use it"
              value={value.include.length ? value.include : ['everyone']}
              onChange={(include) => setDraft({ ...value, include: pickIncludes(value.include, include) })}
              options={withSaved([{ value: 'everyone', label: 'Everyone' }, ...subjects], value.include)}
              searchable
              placeholder="Everyone"
            />
            <MultiSelect
              label="Except"
              value={value.exclude}
              onChange={(exclude) => setDraft({ ...value, exclude })}
              options={withSaved(subjects, value.exclude)}
              searchable
              placeholder="Nobody"
            />
          </div>
        ) : (
          <p className="text-sm text-zinc-200">{access.audience_summary.words}</p>
        )}
        {access.inherited_words && (
          <p className="rounded-lg bg-white/[0.04] px-3.5 py-2.5 text-sm text-zinc-300">{access.inherited_words} Nobody outside that can use it, whatever is picked here.</p>
        )}
      </div>
      <SaveBar dirty={dirty} saving={busy} onDiscard={() => setDraft(null)} onSave={() => void save()} placement="panel" saveLabel="Apply access"
        message={value.include.length ? 'Review who can use it before applying.' : 'Everyone can use it, except those excluded.'} />
    </Card>
  );
}

/** What changes for the person running it, side by side. Only what is true for every agent. */
const HOST_COMPARISON: readonly { what: string; now: string; server: string }[] = [
  { what: 'Chat', now: 'Needs extra setup', server: 'Built in' },
  { what: 'Key', now: 'You replace it', server: 'Renews itself' },
  { what: 'Keeping it running', now: 'Up to you', server: 'Handled for you' },
  { what: 'Model', now: 'Set in its program', server: 'Chosen here' },
  { what: 'Its own scripts', now: 'Runs any', server: 'Added as tools first' },
];

/**
 * Where a company agent runs: on your AI server (it collects the agent's key
 * itself), or in a program on another computer, with what each one means for
 * the person running it. A workspace Owner moves it (PATCH
 * /api/workspace/agents/{id} runtime_hosted, the app's PATCH
 * /api/v1/agents/{id}); it saves at once with Undo. A move that ends a working
 * key asks first.
 */
function WhereItRunsCard({ onDirtyChange, agentId, name, runtimeHosted, model, canChange, opensChat, connected, blocked, takesOver, serverKeys }: ReturnType<typeof agentHostMove> & {
  onDirtyChange?: ReportDirty;
  agentId: string; name: string; runtimeHosted: boolean; canChange: boolean;
  /** It has a working key; without one, no program runs it. */
  connected: boolean;
  /** Moving it onto the AI server turns chat on with it. */
  opensChat: boolean;
  /** Its own model on the AI server (runtime_model); null: it follows the AI server's. */
  model: string | null;
}) {
  // Null while unknown: only a known absence sends an Owner to set one up first.
  const noServer = useCompanyServerConnected() === false;
  const [busy, setBusy] = useState(false);
  const [changed, setChanged] = useState<boolean | null>(null);
  const [pending, setPending] = useState<{ next: boolean; undo: boolean } | null>(null);
  // Its model: only for an agent the AI server runs.
  const modelForm = useRuntimeModelForm(agentId, model, canChange && runtimeHosted, onDirtyChange);
  const save = async (next: boolean, undo = false) => {
    setBusy(true);
    try {
      await workspaceApi(`/api/workspace/agents/${encodeURIComponent(agentId)}`, { method: 'PATCH', body: { runtime_hosted: next } });
      // On its own: an agent that had a key before gets chat once its new one exists, and that must not hold up the move.
      if (next && !undo && opensChat) await workspaceApi(`/api/workspace/agents/${encodeURIComponent(agentId)}`, { method: 'PATCH', body: { chat: true } }).catch(() => undefined);
      invalidateTables(['team_members', 'api_keys']);
      setChanged(undo ? null : next);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not change where it runs');
    } finally {
      setBusy(false);
    }
  };
  const requestMove = (next: boolean, undo = false) => {
    if (next && blocked) return;
    if (next ? takesOver : serverKeys > 0) setPending({ next, undo });
    else void save(next, undo);
  };
  const confirmMove = () => {
    setPending(null);
    if (pending && (!pending.next || !blocked)) void save(pending.next, pending.undo);
  };
  const action = !canChange ? undefined
    : runtimeHosted ? <Button size="sm" variant="secondary" onClick={() => requestMove(false)} disabled={busy}>Run it somewhere else</Button>
      : noServer ? <Button size="sm" href="/ai?tab=setup#ai-server">Set up an AI server</Button>
        : <Button size="sm" onClick={() => requestMove(true)} disabled={busy || !!blocked} aria-describedby={blocked ? 'access-move-blocked' : undefined}>Move to AI server</Button>;
  return (
    <Card fill title="Where it runs" icon={<Server />} id="access-runs-on" action={action}>
      <div className="space-y-4">
        <div>
          <p className="text-sm font-medium text-zinc-200">{runtimeHosted ? 'On your AI server' : 'Outside this app'}</p>
          <p className="mt-0.5 text-xs text-zinc-400">
            {runtimeHosted ? 'Chat, its key and restarts are handled for you.'
              : `${connected ? `A program on another computer runs ${name} and connects with a key.` : `Nothing runs ${name} yet. A program on another computer can, with a key.`} ${canChange ? `Your AI server can run it for you${connected ? ' instead' : ''}.` : 'Only a workspace Owner can move it to your AI server.'}`}
          </p>
          {canChange && changed === runtimeHosted && (runtimeHosted || !blocked) && (
            <UndoLine className="mt-3" busy={busy} onUndo={() => requestMove(!changed, true)}>
              {changed ? 'Moved to your AI server. It picks it up within a minute.' : 'Your AI server no longer runs it.'}
            </UndoLine>
          )}
        </div>
        {canChange && !runtimeHosted && (
          <table className="w-full table-fixed text-left text-xs">
            <caption className="sr-only">Running it outside this app compared with your AI server</caption>
            <thead>
              <tr className="border-b border-white/[0.06] text-zinc-400">
                <td className="w-[32%] py-2 pr-3" />
                <th scope="col" className="py-2 pr-3 font-medium">Now</th>
                <th scope="col" className="py-2 font-medium text-brand-300">AI server</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {HOST_COMPARISON.map((row) => (
                <tr key={row.what}>
                  <th scope="row" className="py-2 pr-3 font-normal text-zinc-400">{row.what}</th>
                  <td className="py-2 pr-3 text-zinc-300">{row.now}</td>
                  <td className="py-2 text-zinc-200">{row.server}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {canChange && !runtimeHosted && blocked && <p id="access-move-blocked" className="text-xs text-amber-300">{blocked}</p>}
        {runtimeHosted && modelForm.field}
      </div>
      {runtimeHosted && modelForm.bar}
      <ConfirmDialog
        isOpen={pending?.next === true}
        onClose={() => setPending(null)}
        onConfirm={confirmMove}
        title="Move it to your AI server?"
        message={`Your AI server takes over ${name} within a minute. Its current key then stops working, so the program that runs it now stops too. That program's scripts do not move with it.`}
        confirmLabel="Move to AI server"
        variant="default"
      />
      <ConfirmDialog
        isOpen={pending?.next === false}
        onClose={() => setPending(null)}
        onConfirm={confirmMove}
        title="Run it somewhere else?"
        message={`Your AI server stops running ${name}, and the ${serverKeys === 1 ? 'key it collected stops' : `${serverKeys} keys it collected stop`} working at once. Then give a new key to the program that will run it.`}
        confirmLabel="Stop running it"
        variant="danger"
      />
    </Card>
  );
}

/**
 * Where an assistant runs: always on your AI server, with its own model
 * there for a workspace Owner to set.
 */
function AssistantRunsOnCard({ agentId, model, canChange, onDirtyChange }: { onDirtyChange?: ReportDirty; agentId: string; model: string | null; canChange: boolean }) {
  const modelForm = useRuntimeModelForm(agentId, model, canChange, onDirtyChange);
  return (
    <Card fill title="Where it runs" icon={<Server />} id="access-runs-on" bodyClassName="px-4 lg:px-5">
      <div className="space-y-4 pb-4 lg:pb-5">
        <div>
          <p className="text-sm font-medium text-zinc-200">On your AI server</p>
          <p className="mt-0.5 text-xs text-zinc-400">Chat, its key and restarts are handled for you.</p>
        </div>
        {modelForm.field}
      </div>
      {modelForm.bar}
    </Card>
  );
}

/**
 * The model an agent runs on the AI server (runtime_model), for an agent the
 * AI server runs: a workspace Owner types a model id, saved on blur
 * (PATCH /api/workspace/agents/{id}, the app's PATCH /api/v1/agents/{id});
 * empty clears it, so it follows the AI server's model. Anyone else reads it.
 */
function useRuntimeModelForm(agentId: string, saved: string | null, canChange: boolean, onDirtyChange: ReportDirty | undefined): { field: ReactNode; bar: ReactNode } {
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  // What this save stored, until the agent's page reads it back.
  const [stored, setStored] = useState<{ base: string | null; value: string | null } | null>(null);
  const current = stored && stored.base === saved ? stored.value : saved;
  if (stored && stored.base !== saved) setStored(null);
  const value = draft ?? current ?? '';
  const next = value.trim();
  const dirty = draft !== null && next !== (current ?? '');
  useReportDirty(onDirtyChange, canChange && (dirty || busy));
  const invalid = next !== '' && !RUNTIME_MODEL_PATTERN.test(next);
  const save = async () => {
    if (!canChange || !dirty || busy || invalid || editing) return false;
    setBusy(true);
    try {
      await workspaceApi(`/api/workspace/agents/${encodeURIComponent(agentId)}`, { method: 'PATCH', body: { runtime_model: next || null } });
      invalidateTables(['team_members']);
      setStored({ base: saved, value: next || null });
      setDraft(current => draftAfterSave(current, draft));
    } finally {
      setBusy(false);
    }
  };
  if (!canChange) {
    if (draft !== null) setDraft(null);
    if (editing) setEditing(false);
    return { field: <p className="text-xs text-zinc-400">{current ? `Model: ${current}` : "Model: follows the AI server's model"}</p>, bar: null };
  }
  return {
    field: (
      <TextInput label="Model" value={value} onChange={setDraft} onFocus={() => setEditing(true)} onBlur={() => setEditing(false)}
        onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} placeholder="Follows the AI server's model" maxLength={100} spellCheck={false}
        description="Leave it empty to follow the AI server's model." error={invalid ? 'Use letters, digits and . _ : / - only' : undefined} />
    ),
    bar: <AutoSave dirty={dirty} value={next} delay={0} saving={busy} paused={editing} disabled={invalid}
      onDiscard={() => setDraft(null)} onSave={save} />,
  };
}
