'use client';

import { Bone, Skeleton } from '@/components/ui/Skeleton';

import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Ban, KeyRound, PauseCircle, Pencil, PlayCircle, Server } from 'lucide-react';
import { demoBlocked } from '@/components/settings/assistants/demo';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Pill } from '@/components/ui/Pill';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { ShowMore, SHOW_MORE_STEP } from '@/components/ui/ShowMore';
import { toast } from '@/components/ui/Toast';
import { UndoLine } from '@/components/ui/UndoLine';
import { useDemo } from '@/lib/demo-context';
import { keyPauseAction } from '@/lib/developers-settings';
import { hostKeyExpiry, hostRunsLine, nextHostKeyName, workingHostKeys } from '@/lib/host-keys-ui';
import { invalidateTables, useRead } from '@/lib/query-cache';
import { aiServerReadFor, assistantSettingsReadFor, hostKeyAgentsRead } from '@/lib/reads';
import { isModuleEnabled } from '@/lib/access-control';
import { useAuth } from '@/lib/auth-context';
import { AssistantsConnection } from '@/components/settings/assistants/AssistantsConnection';
import { ASSISTANT_SERVICE_ANCHOR } from '@/lib/assistant';
import { AiServerLine, type AiServerStatus } from './AiServerLine';
import { useApp } from '@/lib/store';
import { workspaceApi } from '@/lib/agent-workspace';
import { formatAgo, formatDay } from '@/lib/time-format';
import type { ApiKey } from '@/lib/types';
import { AgentServerDialog } from './AgentServerDialog';
import { aiServerHealth, AiServerSetup } from './AiServerSetup';
import { type AiServerView, AI_SERVER_DOCS_URL, aiServerDownSince, backupAlert, backupLine, modelHoldLine } from '@/lib/ai-server';
import { ServerUpdateLine } from './AiServerUpdates';
import { ServerHealth } from './ServerHealth';
import { HostAgentsModal } from './HostAgentsModal';

/** One standard connection covers both kinds of agent. Keep separate hosts available for older installs. */
export function AiServerCard({ active }: { active: boolean }) {
  const { apiKeys, team, setApiKeyPaused, revokeApiKey } = useApp();
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const assistantSettings = useRead(assistantSettingsReadFor(isDemoMode)).data;
  const assistantsOn = isModuleEnabled(access, 'agents') && assistantSettings?.enabled === true;
  // Delay the per-host reads until expansion, then preserve any one-time key on collapse.
  const [options, setOptions] = useState<'initial' | 'open' | 'closed'>('initial');
  const openedAdvanced = options !== 'initial';
  const optionsOpen = options === 'open';
  const [shown, setShown] = useState(SHOW_MORE_STEP);
  // The AI server key and the runtime's heartbeat (the setup wizard and the health line).
  const server = useRead(aiServerReadFor(isDemoMode));
  const [wizard, setWizard] = useState<{ startAt: number; secret?: string } | null>(null);
  const [replacing, setReplacing] = useState<AiServerView['keys'][number] | null>(null);
  const [serverBusy, setServerBusy] = useState(false);
  const connections = server.data?.keys ?? [];
  const keys = useMemo(() => {
    const standard = new Set(server.data?.keys.map((key) => key.id));
    return workingHostKeys(apiKeys, team).filter((key) => !standard.has(key.id));
  }, [apiKeys, team, server.data]);
  const serverKey = connections.find((key) => key.heartbeat && key.heartbeat.reported_at === server.data?.heartbeat?.reported_at)
    ?? connections[0];
  const rival = server.data?.keys.find((key) => key.heartbeat?.rival)?.heartbeat?.rival ?? null;
  const rivalKeyId = server.data?.keys.find((key) => key.heartbeat?.rival)?.id ?? null;

  // Replace key: a new AI server key, then the old one revoked with every key it collected; the setup shows the new one once.
  const replaceKey = async () => {
    if (!replacing || serverBusy) return;
    setServerBusy(true);
    try {
      const made = await workspaceApi<{ secret: string }>('/api/workspace/ai-server/key', { method: 'POST', body: { replace_key_id: replacing.id } });
      invalidateTables(['api_keys']);
      setWizard({ startAt: 1, secret: made.secret });
      server.reload();
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not replace the key');
    } finally {
      setServerBusy(false);
      setReplacing(null);
    }
  };
  // Move to this server: the server that was refused on the key takes over.
  const moveRuntime = async () => {
    if (!rivalKeyId) return;
    setServerBusy(true);
    try {
      await workspaceApi('/api/workspace/ai-server/move-runtime', { method: 'POST', body: { key_id: rivalKeyId } });
      toast('success', 'The other server takes over within a minute');
      server.reload();
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not move the AI server');
    } finally {
      setServerBusy(false);
    }
  };
  const showWizard = !isDemoMode && wizard !== null;
  const watchServer = active && !showWizard && !isDemoMode && !!serverKey;
  const { reload } = server;
  useEffect(() => {
    if (!watchServer) return;
    const refresh = () => { if (!document.hidden) reload(); };
    const timer = window.setInterval(refresh, 30_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [watchServer, reload]);

  const hasSummary = !showWizard && !isDemoMode && !!server.data?.heartbeat && !!serverKey;
  const health = aiServerHealth(server.data ?? null);
  // Show the backup status by recovery options. Keep a late backup warning visible unless the server is down.
  const backup = server.data?.backup;
  const backupWords = !showWizard && serverKey && (backup?.state === 'off'
    ? 'Backups are off. Open options to see how to turn them on.'
    : backupLine(backup));
  const backupLate = aiServerDownSince(server.data) ? null : backupAlert(server.data?.backup);
  const holdLine = modelHoldLine(server.data?.heartbeat?.model_hold);

  // Fixed when the dialog opens, so its title and key name stay put once the new key lists.
  const [settingUp, setSettingUp] = useState<{ title: string; keyName: string } | null>(null);

  const [editing, setEditing] = useState<ApiKey | null>(null);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);
  const [pausedHere, setPausedHere] = useState<string | null>(null);
  const [undoing, setUndoing] = useState(false);

  const setUp = () => {
    if (demoBlocked(isDemoMode)) return;
    setSettingUp({ title: keys.length ? 'Add another server' : 'Set up AI server', keyName: nextHostKeyName(keys) });
  };
  const edit = (key: ApiKey) => { if (!demoBlocked(isDemoMode)) setEditing(key); };

  const pause = async (key: ApiKey, paused: boolean) => {
    if (demoBlocked(isDemoMode)) return;
    try {
      await setApiKeyPaused(key.id, paused);
      if (paused) setPausedHere(key.id);
      else {
        setPausedHere((current) => (current === key.id ? null : current));
        toast('success', `${key.name} works again`);
      }
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not change the key');
    }
  };
  const undoPause = async (key: ApiKey) => {
    setUndoing(true);
    try {
      await setApiKeyPaused(key.id, false);
      setPausedHere(null);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not resume the key');
    } finally {
      setUndoing(false);
    }
  };

  const actionsFor = (key: ApiKey): RowAction[] => [
    { label: 'Edit agents', icon: <Pencil size={14} aria-hidden="true" />, onClick: () => edit(key) },
    ...(keyPauseAction(key) === 'pause' ? [{ label: 'Pause', icon: <PauseCircle size={14} aria-hidden="true" />, onClick: () => void pause(key, true) }] : []),
    ...(keyPauseAction(key) === 'resume' ? [{ label: 'Resume', icon: <PlayCircle size={14} aria-hidden="true" />, onClick: () => void pause(key, false) }] : []),
    { label: 'Revoke', icon: <Ban size={14} aria-hidden="true" />, onClick: () => setRevoking(key), variant: 'danger', divider: true },
  ];


  // Connected once a working key has been used; a key never used waits for its server.
  const agentsStatus: AiServerStatus = keys.length === 0 ? 'none' : keys.some((k) => k.last_used_at && !k.paused_at) ? 'connected' : 'waiting';
  const agentsLine = keys.length === 0
    ? 'Use a separate server for selected company agents.'
    : `${keys.length} server ${keys.length === 1 ? 'key' : 'keys'}. Each key works for the agents you select.`;

  const companyAgents = openedAdvanced && (
    <>
      <div className="px-4 py-3 lg:px-5">
        <AiServerLine headingId="ai-server-agents" title="Separate company servers" status={agentsStatus} line={agentsLine}
          action={!isDemoMode && <Button variant="secondary" size="sm" onClick={setUp}>Add host</Button>} />
      </div>
      {keys.length > 0 && (
        <>
        <ul aria-labelledby="ai-server-agents" className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
          {keys.slice(0, shown).map((key) => (
            <HostKeyRow key={key.id} apiKey={key} actions={actionsFor(key)} onTickAgents={() => edit(key)}
              notice={pausedHere === key.id && key.paused_at
                ? <UndoLine className="mt-2" onUndo={() => void undoPause(key)} busy={undoing}>Paused {key.name}.</UndoLine>
                : undefined} />
          ))}
        </ul>
        <ShowMore shown={Math.min(shown, keys.length)} total={keys.length} onMore={() => setShown(shown + SHOW_MORE_STEP)} noun="keys" className="border-t border-white/[0.06]" />
        </>
      )}
    </>
  );

  return (
    <>
      <Card
        title="AI server"
        icon={<Server />}
        id="ai-server-card"
        description="One server runs personal assistants and company agents. You manage the computer and the AI provider account."
        bodyClassName="pb-1"
      >
        <div id={ASSISTANT_SERVICE_ANCHOR} className="@container/server scroll-mt-6 border-t border-white/[0.06]">
          <div className={hasSummary
            ? 'grid [&>*+*]:border-t [&>*]:border-white/[0.06] @[62rem]/server:grid-cols-2 @[62rem]/server:[&>*:nth-child(2)]:border-t-0 @[62rem]/server:[&>*:nth-child(even)]:border-l'
            : 'divide-y divide-white/[0.06]'}>
            <div className="px-4 py-4 lg:px-5">
              {showWizard ? (
                <AiServerSetup active={active} key={wizard?.secret ? 'replacement' : 'setup'} view={server.data ?? null} reload={server.reload} startAt={wizard?.startAt ?? 0} initialSecret={wizard?.secret} onHostKey={setUp}
                  onDone={() => { setWizard(null); server.reload(); }} />
              ) : server.data && !serverKey ? (
                <AiServerLine headingId="ai-server-runtime" title="Server connection" status="none"
                  line="You need a computer that stays on and has Docker Compose installed."
                  action={!isDemoMode && <Button size="sm" onClick={() => setWizard({ startAt: 0 })}>I have a server</Button>} />
              ) : server.data ? (
                <AiServerLine headingId="ai-server-runtime" title="Server connection" status={health.status} line={<>{health.line}{holdLine && <span className="mt-1 block">{holdLine}</span>}</>}
                  action={isDemoMode ? undefined : <>
                    <Button size="sm" variant="secondary" onClick={() => setWizard({ startAt: 4 })}>Check connection</Button>
                    <RowActionsMenu label="More for the AI server" actions={[
                      { label: 'Set up again', icon: <Server size={14} aria-hidden="true" />, onClick: () => setWizard({ startAt: 0 }) },
                      { label: 'Replace key', icon: <KeyRound size={14} aria-hidden="true" />, onClick: () => setReplacing(serverKey) },
                    ]} />
                  </>} />
              ) : server.failed ? (
                <AiServerLine headingId="ai-server-runtime" title="Server connection" status={null} line={<span role="alert">Could not check the AI server.</span>}
                  action={<Button variant="secondary" size="sm" onClick={server.reload}>Try again</Button>} />
              ) : (
                <AiServerLine headingId="ai-server-runtime" title="Server connection" status={null}
                  line={<span role="status" aria-label="Checking the AI server" aria-busy="true"><Bone className="h-3 w-48 max-w-full" /></span>}
                  action={<Bone className="h-7 w-28" />} />
              )}
              {!showWizard && backupLate && (
                <div role="alert" className="mt-3 flex items-start gap-3 rounded-lg bg-amber-500/[0.10] px-4 py-3 text-sm text-zinc-100">
                  <AlertTriangle size={15} className="mt-0.5 flex-shrink-0 text-amber-300" aria-hidden="true" />
                  <p className="min-w-0 flex-1">{backupLate}</p>
                </div>
              )}
              {!showWizard && rival && (
                <div role="alert" className="mt-3 flex flex-col gap-3 rounded-lg bg-amber-500/[0.10] px-4 py-3 text-sm text-zinc-100 sm:flex-row sm:items-start">
                  <AlertTriangle size={15} className="mt-0.5 flex-shrink-0 text-amber-300" aria-hidden="true" />
                  <p className="min-w-0 flex-1">
                    A second server tried to use this key {formatAgo(rival.seen_at, { midSentence: true })}. Only one server can use it at a time.
                    {' '}If you moved, transfer the key. Otherwise, stop the second server.
                  </p>
                  <Button size="sm" variant="secondary" className="self-start" disabled={serverBusy} onClick={() => void moveRuntime()}>Transfer to second server</Button>
                </div>
              )}
            </div>
            {!showWizard && serverKey && <ServerHealth heartbeat={server.data?.heartbeat ?? null} />}
            {hasSummary && server.data && (
              <div className="px-4 py-4 lg:px-5">
                {server.refreshFailed ? <AiServerLine title="Software updates" headingId="ai-server-software" status={null}
                  line="Could not refresh update status." action={<Button size="sm" variant="secondary" onClick={reload}>Try again</Button>} />
                  : <ServerUpdateLine view={server.data} connection={serverKey} summary />}
              </div>
            )}
            <div className="px-4 py-4 lg:px-5">
              <AiServerLine
                title="Other servers and recovery"
                headingId="ai-server-options"
                status={null}
                line={backupWords || 'Manage separate connections or restore a backup on a new server.'}
                action={<Button id="ai-server-options-toggle" size="sm" variant="secondary" aria-expanded={optionsOpen} aria-controls="ai-server-options-panel"
                  onClick={() => setOptions(optionsOpen ? 'closed' : 'open')}>{optionsOpen ? 'Hide options' : 'Show options'}</Button>}
              />
            </div>
          </div>
          <div id="ai-server-options-panel" hidden={!optionsOpen} className="border-t border-white/[0.06] pt-4 text-sm text-zinc-300">
            <div className="space-y-3 px-4 pb-4 text-xs text-zinc-400 lg:px-5">
              {backup?.state === 'off' && <p>{backupLine(backup)}</p>}
              {isDemoMode && health.status === 'connected' && server.data?.heartbeat && (
                <p>Server version {server.data.heartbeat.version ?? 'unknown'}. Model {server.data.heartbeat.model ?? 'unknown'}.</p>
              )}
              <p>The standard server gets assistant keys automatically. Separate keys are only needed for older software or a custom server.</p>
              <p>Moving to a new server? Keep the original backup passphrase and restore your data before starting it. Check the connection, provider and each linked service afterwards.</p>
              <div className="flex flex-wrap gap-3">
                {!isDemoMode && serverKey && backup?.state !== 'off' && <Button size="sm" variant="secondary" href={AI_SERVER_DOCS_URL} target="_blank" rel="noreferrer">Server guide</Button>}
                <Button size="sm" variant="secondary" href={`${AI_SERVER_DOCS_URL}#backups`} target="_blank" rel="noreferrer">Recovery guide</Button>
                <Button size="sm" variant="secondary" href="/settings/developers#api-keys">Manage keys</Button>
              </div>
            </div>
            {companyAgents}
            {openedAdvanced && server.data && !serverKey && (
              <div className="px-4 py-3 lg:px-5">
                <AssistantsConnection assistantsOn={assistantsOn} />
              </div>
            )}
          </div>
        </div>
      </Card>

      <AgentServerDialog isOpen={!!settingUp} onClose={() => setSettingUp(null)}
        title={settingUp?.title ?? 'Set up AI server'} keyName={settingUp?.keyName ?? nextHostKeyName(keys)} />

      <HostAgentsModal apiKey={editing} onClose={() => setEditing(null)} />

      <ConfirmDialog
        isOpen={!!replacing}
        onClose={() => setReplacing(null)}
        onConfirm={() => void replaceKey()}
        title="Replace server key?"
        message={`Replacing ${replacing?.name} (${replacing?.prefix}…) immediately stops it and every agent key it collected. Install the new key in your server’s .env file and restart the server to reconnect.`}
        confirmLabel="Replace key"
        variant="danger"
      />

      <ConfirmDialog
        isOpen={!!revoking}
        onClose={() => setRevoking(null)}
        onConfirm={() => {
          if (!revoking) return;
          void revokeApiKey(revoking.id).then(confirmed => {
            if (confirmed) toast('success', `${revoking.name} revoked`);
          });
        }}
        title="Revoke this key?"
        message={revoking ? `"${revoking.name}" stops working at once, and your AI server stops running those agents until it gets a new key.` : ''}
        confirmLabel="Revoke"
        variant="danger"
      />
    </>
  );
}

/** One server key: its name, the agents it runs, when it was last used. */
function HostKeyRow({ apiKey, actions, notice, onTickAgents }: { apiKey: ApiKey; actions: RowAction[]; notice?: React.ReactNode; onTickAgents: () => void }) {
  const read = useRead(hostKeyAgentsRead(apiKey.id));
  const running = read.data?.agents.filter((a) => a.status === 'active').length ?? 0;
  const expiry = hostKeyExpiry(apiKey.expires_at, new Date(), (iso) => formatDay(iso));
  return (
    <li className="flex items-start gap-3 px-4 py-3 lg:px-5">
      <Server size={16} className="mt-0.5 flex-shrink-0 text-zinc-500" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="truncate text-sm font-medium text-white">{apiKey.name}</span>
          <code className="font-mono text-xs text-zinc-500">{apiKey.key_prefix}...</code>
          {apiKey.paused_at && <Pill tone="waiting" dot>Paused</Pill>}
          {expiry?.soon && <Pill tone="problem" dot>{expiry.label}</Pill>}
        </p>
        {read.failed && !read.data ? (
          <p className="mt-0.5 text-xs text-zinc-400">
            Could not read its agents.{' '}
            <Button size="sm" variant="secondary" onClick={read.reload}>Try again</Button>
          </p>
        ) : !read.data ? (
          <Skeleton label="Loading server agents" className="mt-1.5"><Bone className="h-3 w-40 max-w-full" /></Skeleton>
        ) : (
          <p className="mt-0.5 text-xs text-zinc-300">{hostRunsLine(read.data)}</p>
        )}
        <p className="mt-0.5 text-xs text-zinc-500">
          {apiKey.last_used_at ? `Last used ${formatAgo(apiKey.last_used_at, { midSentence: true })}` : 'Not used yet'}
          {expiry && !expiry.soon ? `. ${expiry.label}` : ''}
        </p>
        {notice}
      </div>
      <div className="flex flex-shrink-0 items-center gap-2">
        {/* A server with nothing to run: the next step, right on its row. */}
        {read.data && running === 0 && !read.data.all_assistants && <Button size="sm" variant="secondary" onClick={onTickAgents}>Select agents</Button>}
        <RowActionsMenu actions={actions} label={`Actions for ${apiKey.name}`} />
      </div>
    </li>
  );
}
