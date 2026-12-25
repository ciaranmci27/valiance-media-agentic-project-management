'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Ban, Bot, ChevronLeft, KeyRound, PauseCircle, Pencil, PlayCircle, Plus, RefreshCw, Server, ShieldOff, Users } from 'lucide-react';
import { SubNav } from '@/components/ui/Tabs';
import { Bone, SkeletonRows } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/ui/EmptyState';
import { Avatar } from '@/components/ui/Avatar';
import { RevokeUnusedKeysDialog } from '@/components/settings/RevokeUnusedKeysDialog';
import { KEY_TABS, keyTabOf, type KeyTab } from '@/lib/agent-access-ui';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { Button } from '@/components/ui/Button';
import Modal from '@/components/ui/Modal';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { UndoLine } from '@/components/ui/UndoLine';
import { type RowAction } from '@/components/ui/RowActionsMenu';
import { toast } from '@/components/ui/Toast';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { EditApiKeyModal } from '@/components/settings/EditApiKeyModal';
import { NewApiKeyDialog } from '@/components/settings/NewApiKeyDialog';
import { RotateApiKeyDialog } from '@/components/settings/RotateApiKeyDialog';
import { HostAgentsModal } from '@/components/ai/HostAgentsModal';
import { HostKeyServes } from '@/components/ai/HostKeyServes';
import { isHostKeyRow } from '@/lib/host-keys-ui';
import { EndedKeyList, KeyHolderList, KeyList, KeyRow, holderSummary } from '@/components/settings/keys/KeyRows';
import { canEditApiKey, hasPermission, isModuleEnabled } from '@/lib/access-control';
import { AGENT_KEYS_WHO, agentKeyRow, canEditOwnAssistantKey, browseKeys, keyEnded, keyPauseAction, keysInScope, replacedKeyIds, type KeyGroup, type KeyHolder, type KeyListScope } from '@/lib/developers-settings';
import { useRead } from '@/lib/query-cache';
import { connectAiSettingRead, myConnectionsRead } from '@/lib/reads';
import { useDemo } from '@/lib/demo-context';
import type { ApiKey } from '@/lib/types';

const LINK = 'rounded font-medium text-brand-300 underline underline-offset-2 hover:decoration-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500';

const GROUP_LABELS: Record<KeyGroup, string> = { mine: 'Mine', people: 'People', agents: 'Agents' };

/** Keys by state: working (not paused), paused, ended. A connected AI tool's key is never counted. */
function stateCounts(keys: readonly ApiKey[], now: number): Record<KeyTab, number> {
  const counts = { active: 0, paused: 0, revoked: 0 } as Record<KeyTab, number>;
  for (const key of keys) if (key.permissions !== 'connection') counts[keyTabOf(key, now)]++;
  return counts;
}

/**
 * API keys, in two places. `scope="mine"` (AI > Your assistant, beside
 * Connect AI): the person's own keys. `scope="workspace"` (Settings >
 * Developers): every key the person may see, in one section. Someone who
 * sees only their own keys gets just those; an Owner or whoever manages
 * every key gets three groups, Mine, People and Agents, each with its count
 * of working keys. People and Agents list only those who have keys (avatar,
 * name, key count, last use); picking one shows their keys beside the list on
 * desktop, or in its place on phones with a way back. An agent's keys link to
 * its Settings tab, where agent keys are made and replaced (what it may do is
 * one list for company agents). Owners edit their own assistant's keys individually.
 *
 * Your own keys: New key is a short guided dialog, and each key can be
 * edited, rotated (with an overlap), paused or revoked. Anyone else's can be
 * edited, paused or revoked as the server allows (lib/api/key-manage.ts: a
 * non-Owner key manager never touches an Owner's keys). A key a rotation
 * replaced says so and is not rotated again; Revoke names every other key it
 * takes down, with one confirm. Active, Paused and Revoked are tabs, and
 * Revoke unused keys previews keys never used or unused for 90 days before
 * revoking them. While workspace API access is off, a banner says every key
 * is refused.
 */
export function ApiKeysSection({ scope }: { scope: KeyListScope }) {
  const { team, loading, loadErrors, retryFailedLoads, apiKeys: allKeys, revokeApiKey, setApiKeyPaused } = useApp();
  const { teamMemberId, access } = useAuth();
  const { isDemoMode } = useDemo();
  const agentsOn = isModuleEnabled(access, 'agents');
  const isOwner = access?.role === 'owner';
  // Connections already reads the switch alongside the person's connected apps.
  const mineScope = scope === 'mine';
  const connections = useRead(mineScope && !isDemoMode ? myConnectionsRead(false) : null);
  const setting = useRead(!isDemoMode && (!mineScope || connections.failed) ? connectAiSettingRead : null);
  const apiSwitch = connections.data ?? setting.data;
  const canManageAllKeys = hasPermission(access, 'api_keys.manage_all');
  const seesEveryone = scope === 'workspace' && (isOwner || canManageAllKeys);
  // This list's keys only: yours on the AI page, every key you may see in Developers.
  const apiKeys = useMemo(() => {
    const keys = keysInScope(allKeys, scope, teamMemberId);
    // An owner's AI server keys have a dedicated home in workspace Setup.
    return mineScope && isOwner && agentsOn ? keys.filter(key => !isHostKeyRow(key)) : keys;
  }, [allKeys, scope, teamMemberId, mineScope, isOwner, agentsOn]);
  // Revoke unused covers every key this person manages, so it sits where all of them are listed:
  // Developers for anyone, and your own list on the AI page for someone who manages only their own.
  const showRevokeUnused = scope === 'workspace' || !(isOwner || canManageAllKeys);
  const agentIds = useMemo(() => new Set(team.filter((m) => m.role === 'agent').map((m) => m.id)), [team]);

  const [creating, setCreating] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<ApiKey | null>(null);
  const [editTarget, setEditTarget] = useState<ApiKey | null>(null);
  const [rotateTarget, setRotateTarget] = useState<ApiKey | null>(null);
  // An AI server key whose agents are being edited (Owners: lib/host-keys-ui.ts).
  const [hostTarget, setHostTarget] = useState<ApiKey | null>(null);
  const [tab, setTab] = useState<KeyTab>('active');
  const [revokingUnused, setRevokingUnused] = useState(false);
  const [now] = useState(() => Date.now());
  // The key just paused here: its row shows "Paused <name>. Undo" (DESIGN.md Rule 6).
  const [pausedHere, setPausedHere] = useState<{ id: string; name: string } | null>(null);
  const [undoing, setUndoing] = useState(false);

  // What else a revoke takes down (keys this one made, keys it replaced), read before the confirm.
  const [impactAttempt, setImpactAttempt] = useState(0);
  const [alsoRevoked, setAlsoRevoked] = useState<{ id: string; names: string[] | null } | null>(null);
  useEffect(() => {
    if (!revokeTarget || isDemoMode) return;
    const id = revokeTarget.id;
    let live = true;
    fetch(`/api/workspace/api-keys/${encodeURIComponent(id)}/revoke`, { cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload) => {
        if (!live) return;
        const also = (payload?.data?.also ?? null) as { name: string; member_name: string | null }[] | null;
        setAlsoRevoked({ id, names: also ? also.map((key) => (key.member_name ? `${key.name} (${key.member_name})` : key.name)) : null });
      })
      .catch(() => { if (live) setAlsoRevoked({ id, names: null }); });
    return () => { live = false; };
  }, [revokeTarget, isDemoMode, impactAttempt]);
  const also = alsoRevoked && alsoRevoked.id === revokeTarget?.id ? alsoRevoked.names : null;
  const revokeMessage = !revokeTarget ? '' : [
    `This will permanently revoke "${revokeTarget.name}". Anything using it stops working immediately.`,
    also && also.length > 0
      ? `It also revokes ${also.length === 1 ? 'the key' : `${also.length} keys`} it made or replaced: ${also.slice(0, 5).join(', ')}${also.length > 5 ? `, and ${also.length - 5} more` : ''}.`
      : null,
  ].filter(Boolean).join(' ');

  const handleRevokeKey = async () => {
    if (!revokeTarget || (!isDemoMode && !also)) return;
    if (await revokeApiKey(revokeTarget.id)) {
      toast('success', also?.length ? `API key revoked, along with ${also.length} related keys` : 'API key revoked');
    }
  };

  const pause = async (key: ApiKey, paused: boolean) => {
    try {
      await setApiKeyPaused(key.id, paused);
      if (paused) setPausedHere({ id: key.id, name: key.name });
      else {
        setPausedHere((current) => (current?.id === key.id ? null : current));
        toast('success', `${key.name} works again`);
      }
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not change the key');
    }
  };
  const undoPause = async () => {
    const target = pausedHere && apiKeys.find((k) => k.id === pausedHere.id);
    if (!target) return;
    setUndoing(true);
    try {
      await setApiKeyPaused(target.id, false);
      setPausedHere(null);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not resume the key');
    } finally {
      setUndoing(false);
    }
  };
  const pauseNotice = (key: ApiKey) => (pausedHere?.id === key.id && key.paused_at
    ? <UndoLine className="mt-2" onUndo={() => void undoPause()} busy={undoing}>Paused {pausedHere.name}.</UndoLine>
    : undefined);
  // An AI server key (agents.host, an Owner's): only an Owner reads or binds its agents.
  const servesAgents = (key: ApiKey) => isOwner && !isDemoMode && isHostKeyRow(key) && !!key.team_member_id && memberOf(key.team_member_id)?.role === 'owner';
  const rowNotice = (key: ApiKey) => {
    const paused = pauseNotice(key);
    if (!servesAgents(key)) return paused;
    return <><HostKeyServes keyId={key.id} />{paused}</>;
  };

  const revokeAction = (key: ApiKey): RowAction => ({ label: 'Revoke', icon: <Ban size={14} aria-hidden="true" />, onClick: () => { setAlsoRevoked(null); setRevokeTarget(key); }, variant: 'danger', divider: true });
  // Agent keys: always listed, editable and revocable; Open Connect only where the profile opens.
  const agentRow = agentKeyRow({ agentsOn, canManageAgents: hasPermission(access, 'agents.manage'), canManageAllKeys });

  const editLabel = (key: ApiKey) => {
    const member = memberOf(key.team_member_id);
    return member?.role === 'agent' && (member.status !== 'active' || key.disabled_at || !canEditOwnAssistantKey(access, member.delegate_of))
      ? 'Edit name' : 'Edit name and access';
  };

  const actionsFor = (key: ApiKey, own: boolean): RowAction[] => [
    ...(servesAgents(key) ? [{ label: 'Edit agents', icon: <Server size={14} aria-hidden="true" />, onClick: () => setHostTarget(key) }] : []),
    ...(canEditApiKey(access, teamMemberId, key)
      ? [{ label: editLabel(key), icon: <Pencil size={14} aria-hidden="true" />, onClick: () => setEditTarget(key) }]
      : []),
    // Rotating is for your own keys (an agent's rotate on its profile), and a key is replaced once: rotate its newest key.
    ...(own && !replaced.has(key.id) ? [{ label: 'Rotate', icon: <RefreshCw size={14} aria-hidden="true" />, onClick: () => setRotateTarget(key) }] : []),
    // Every key listed here is one this person may pause (its member, its creator, or api_keys.manage_all: lib/api/key-manage.ts).
    ...(keyPauseAction(key) === 'pause' ? [{ label: 'Pause', icon: <PauseCircle size={14} aria-hidden="true" />, onClick: () => void pause(key, true) }] : []),
    ...(keyPauseAction(key) === 'resume' ? [{ label: 'Resume', icon: <PlayCircle size={14} aria-hidden="true" />, onClick: () => void pause(key, false) }] : []),
    revokeAction(key),
  ];

  const memberOf = (id: string | null) => (id ? team.find((m) => m.id === id) : undefined);
  const memberName = (id: string | null) => memberOf(id)?.name ?? 'Unknown member';
  const browse = browseKeys(apiKeys, { me: teamMemberId, agentIds, seesEveryone, agentsOn, nameOf: memberName });
  const [group, setGroup] = useState<KeyGroup>('mine');
  const shownGroup: KeyGroup = browse.groups.includes(group) ? group : 'mine';
  // The person or agent picked in People or Agents: undefined until one is picked.
  const [picked, setPicked] = useState<{ group: KeyGroup; memberId: string | null } | null>(null);
  const holders = shownGroup === 'people' ? browse.people : shownGroup === 'agents' ? browse.agents : [];
  const pickedHere = picked && picked.group === shownGroup ? holders.find((h) => h.memberId === picked.memberId) ?? null : null;
  // On desktop the first one shows beside the list until another is picked; phones show the list first.
  const detail = pickedHere ?? holders[0] ?? null;
  const replaced = useMemo(() => replacedKeyIds(apiKeys), [apiKeys]);
  const counts = stateCounts(apiKeys, now);
  const pickGroup = (next: KeyGroup) => { setGroup(next); setPicked(null); setTab('active'); };
  const pickHolder = (holder: KeyHolder<ApiKey>) => { setPicked({ group: shownGroup, memberId: holder.memberId }); setTab('active'); };

  // A few keys set the card's own height. Only a long list scrolls beside the other cards.
  const scrolls = mineScope && apiKeys.length > 4;

  /** The state tabs and the keys on the picked one, for one set of keys (yours, or one person's or agent's). */
  const keysByState = (keys: readonly ApiKey[], who: { own: boolean; agent: boolean; listKey: string }) => {
    const here = stateCounts(keys, now);
    const emptyClass = mineScope ? (scrolls ? 'min-h-full' : 'grow') : undefined;
    const working = keys.filter((key) => key.permissions !== 'connection' && keyTabOf(key, now) === tab && tab !== 'revoked');
    const ended = keys.filter((key) => keyEnded(key)).sort((a, b) => endedAt(b) - endedAt(a));
    return {
      tabs: (
        <SubNav
          size={mineScope ? 'sm' : undefined}
          label="Keys by state"
          items={KEY_TABS.map((item) => ({ key: item.key, label: item.label, count: here[item.key] }))}
          active={tab}
          onChange={setTab}
        />
      ),
      list: tab === 'revoked' ? (
        ended.length > 0
          ? <EndedKeyList key={`${who.listKey}-ended`} keys={ended} />
          : <EmptyState compact className={emptyClass} icon={<Ban />} title="No revoked keys" description="Revoked and expired keys are kept here for the record." />
      ) : working.length > 0 ? (
        <KeyList
          key={`${who.listKey}-${tab}`}
          label={who.own ? 'Your API keys' : 'API keys'}
          keys={working}
          renderRow={(key) => (
            <KeyRow key={key.id} apiKey={key} replaced={replaced.has(key.id)} actions={actionsFor(key, who.own)} notice={rowNotice(key)} />
          )}
        />
      ) : tab === 'paused' ? (
        <EmptyState compact className={emptyClass} icon={<PauseCircle />} title="No paused keys" description="Pause a key from its menu to stop it for a while without losing it." />
      ) : mineScope && keys.length > 0 ? (
        <EmptyState compact className={emptyClass} icon={<KeyRound />} title="No active keys" description="Check paused or revoked keys, or create a new one." />
      ) : mineScope ? (
        <EmptyState compact className={emptyClass} icon={<KeyRound />} title="No personal keys yet" description="Create a key if a tool or script asks for one." />
      ) : who.own ? (
        <EmptyState compact icon={<KeyRound />} title="No keys yet" description="Make one to connect a script, a tool or an AI client." />
      ) : (
        <EmptyState compact icon={<KeyRound />} title="No working keys" description={who.agent ? 'Make a new key on the agent\'s Settings tab.' : 'Keys they make show here.'} />
      ),
    };
  };

  const apiOffBanner = apiSwitch && !apiSwitch.api_enabled && (
    <div role="status" className="mb-4 flex items-start gap-3 rounded-lg bg-amber-500/[0.14] px-3.5 py-3 text-sm text-zinc-200">
      <ShieldOff size={16} className="mt-0.5 flex-shrink-0" aria-hidden="true" />
      <p className="min-w-0 flex-1">
        Keys and agents are turned off for this workspace, so every key below is refused until they are back on.{' '}
        {isOwner
          ? <Link href="/settings/security#api-access" className={LINK}>Turn them on in Security</Link>
          : 'Ask an Owner to turn it on.'}
      </p>
    </div>
  );

  // Where agent keys are made, or that agents are off while their keys still work.
  const agentNote = (
    <div className="mb-4 flex items-start gap-3 rounded-lg bg-white/[0.03] px-3.5 py-3">
      <Bot size={16} className="mt-0.5 flex-shrink-0 text-zinc-400" aria-hidden="true" />
      <p className="min-w-0 flex-1 text-sm text-zinc-300">
        {agentsOn ? (
          agentRow.openConnect
            ? <>Agent keys are made and replaced on each agent&apos;s page, under Settings.</>
            : AGENT_KEYS_WHO
        ) : (
          <>
            AI agents are switched off, but their keys keep working until you revoke them here.{' '}
            {isOwner && <Link href="/settings/security#agents-pause" className={LINK}>Pause every agent</Link>}
          </>
        )}
      </p>
    </div>
  );

  const mineView = keysByState(browse.mine, { own: true, agent: false, listKey: 'mine' });
  const holderView = detail ? keysByState(detail.keys, { own: false, agent: shownGroup === 'agents', listKey: `${shownGroup}-${detail.memberId}` }) : null;
  const groupNoun = shownGroup === 'agents' ? 'Agents' : 'People';

  if (mineScope && loading) return <PersonalKeysSkeleton />;
  const failed = mineScope && loadErrors.includes('apiKeys');
  return (
    <>
      <section id={mineScope ? 'my-keys' : 'api-keys'} className={`glass-card rounded-xl p-4 lg:p-5 scroll-mt-6 ${mineScope ? 'card-fill' : ''}`} aria-labelledby={`${scope}-keys-heading`}>
        {/* Old links to #my-keys land here too. */}
        {!mineScope && <span id="my-keys" className="block scroll-mt-6" aria-hidden="true" />}
        <SettingsSectionHeader
          icon={KeyRound}
          title={mineScope ? 'Your keys' : 'API keys'}
          headingId={`${scope}-keys-heading`}
          description={mineScope ? (
            <>Tools using these keys act as you. Agents have separate keys. <Link href="/api/docs" className={LINK}>API docs</Link></>
          ) : seesEveryone ? (
            <>Yours, other people&apos;s and agents&apos;. Pick a person or agent to see and manage their keys. The <Link href="/api/docs" className={LINK}>API docs</Link> say how to use one.</>
          ) : (
            <>For a script or tool that cannot sign in with Connect AI. It works as you, and does only what you tick. The <Link href="/api/docs" className={LINK}>API docs</Link> say how to use one.</>
          )}
          action={(
            <div className="flex flex-wrap items-center gap-2">
              {!failed && showRevokeUnused && counts.active + counts.paused > 0 && (
                <Button size="sm" variant="secondary" onClick={() => setRevokingUnused(true)} icon={<Ban size={14} aria-hidden="true" />}>
                  Revoke unused
                </Button>
              )}
              <Button size="sm" onClick={() => setCreating(true)} icon={<Plus size={14} aria-hidden="true" />}>
                New key
              </Button>
            </div>
          )}
        />

        {apiOffBanner}

        {failed ? (
          <EmptyState compact className="grow" variant="error" title="Could not load your keys" onRetry={retryFailedLoads} />
        ) : (
          <div className={mineScope ? 'card-fill-grow flex flex-col' : undefined}>
            {/* Mine, People, Agents for whoever sees everyone's keys; the state tabs sit beside them on Mine. */}
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              {browse.groups.length > 1 && (
                <SubNav
                  label="Whose keys"
                  items={browse.groups.map((key) => ({ key, label: GROUP_LABELS[key], count: browse.counts[key], icon: key === 'mine' ? KeyRound : key === 'people' ? Users : Bot }))}
                  active={shownGroup}
                  onChange={pickGroup}
                />
              )}
              {shownGroup === 'mine' && mineView.tabs}
            </div>

            {shownGroup === 'mine' && (mineScope && browse.mine.length
              ? <div className={scrolls ? 'card-scroll' : 'flex grow flex-col'}>{mineView.list}</div>
              : mineView.list)}

            {shownGroup !== 'mine' && (
              <>
                {shownGroup === 'agents' && agentNote}
                {holders.length === 0 ? (
                  shownGroup === 'agents'
                    ? <EmptyState compact icon={<Bot />} title="No agent keys" description="Keys made for agents show here." />
                    : <EmptyState compact icon={<Users />} title="No one else has a key" description="Keys other people make show here, grouped by person." />
                ) : (
                  <div className="grid gap-4 lg:grid-cols-[340px_minmax(0,1fr)]">
                    <div className={pickedHere ? 'hidden lg:block' : undefined}>
                      <KeyHolderList
                        label={shownGroup === 'agents' ? 'Agents with keys' : 'People with keys'}
                        holders={holders}
                        selectedId={detail?.memberId}
                        avatarOf={(id) => memberOf(id)?.avatar}
                        onSelect={pickHolder}
                      />
                    </div>
                    {detail && holderView && (
                      <div className={`min-w-0 ${pickedHere ? '' : 'hidden lg:block'}`}>
                        <nav aria-label="Breadcrumb" className="mb-3 lg:hidden">
                          <button
                            type="button"
                            onClick={() => setPicked(null)}
                            className="inline-flex items-center gap-1 rounded-md py-0.5 pr-1 text-sm text-zinc-400 transition-colors hover:text-zinc-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                          >
                            <ChevronLeft size={16} aria-hidden="true" />
                            {groupNoun}
                          </button>
                        </nav>
                        <div className="mb-3 flex flex-wrap items-center gap-3">
                          <Avatar name={detail.name} src={memberOf(detail.memberId)?.avatar} id={detail.memberId ?? undefined} size="md" />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-semibold text-white">{detail.name}</p>
                            <p className="truncate text-xs text-zinc-400">{holderSummary(detail)}</p>
                          </div>
                          {shownGroup === 'agents' && agentRow.openConnect && detail.memberId && (
                            <Button size="sm" variant="secondary" href={`/ai/agents/${detail.memberId}?tab=access`}>
                              Open Settings
                            </Button>
                          )}
                        </div>
                        <div className="mb-3">{holderView.tabs}</div>
                        {holderView.list}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </section>

      <NewApiKeyDialog isOpen={creating} onClose={() => setCreating(false)} />

      {showRevokeUnused && <RevokeUnusedKeysDialog isOpen={revokingUnused} onClose={() => setRevokingUnused(false)} demoKeys={apiKeys} team={team} />}

      <RotateApiKeyDialog apiKey={rotateTarget} onClose={() => setRotateTarget(null)} />

      <HostAgentsModal apiKey={hostTarget} onClose={() => setHostTarget(null)} />

      <EditApiKeyModal
        apiKey={editTarget}
        memberName={
          editTarget && editTarget.team_member_id !== teamMemberId
            ? team.find((m) => m.id === editTarget.team_member_id)?.name ?? 'this member'
            : null
        }
        onClose={() => setEditTarget(null)}
      />

      <Modal isOpen={!!revokeTarget && !isDemoMode && !also} title="Check affected keys" size="sm" onClose={() => setRevokeTarget(null)}>
        {alsoRevoked ? (
          <EmptyState compact variant="error" title="Could not check which keys would be revoked" onRetry={() => {
            setAlsoRevoked(null);
            setImpactAttempt((attempt) => attempt + 1);
          }} />
        ) : <p role="status" className="text-sm text-zinc-400">Checking which keys would be revoked</p>}
      </Modal>
      <ConfirmDialog
        isOpen={!!revokeTarget && (isDemoMode || !!also)}
        onClose={() => setRevokeTarget(null)}
        onConfirm={handleRevokeKey}
        title="Revoke this key?"
        message={revokeMessage}
        confirmLabel="Revoke"
        variant="danger"
      />
    </>
  );
}

const endedAt = (key: ApiKey) => new Date(key.revoked_at ?? key.disabled_at ?? key.expires_at ?? key.updated_at).getTime();

export function PersonalKeysSkeleton() {
  return (
    <section id="my-keys" className="glass-card card-fill scroll-mt-6 rounded-xl p-4 lg:p-5">
      <SettingsSectionHeader icon={KeyRound} title="Your keys" description={<Bone className="h-4 w-56 max-w-full" />}
        action={<Bone className="h-8 w-24 rounded-lg" />} />
      <Bone className="mb-4 h-9 w-56 max-w-full rounded-lg" />
      <SkeletonRows label="Loading key list" rows={2} action />
    </section>
  );
}
