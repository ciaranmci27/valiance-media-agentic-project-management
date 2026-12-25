'use client';

import { Bone, Skeleton } from '@/components/ui/Skeleton';

import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Ban, PauseCircle, Pencil, PlayCircle, Server } from 'lucide-react';
import { demoBlocked } from '@/components/settings/assistants/demo';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Pill } from '@/components/ui/Pill';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { ShowMore, SHOW_MORE_STEP } from '@/components/ui/ShowMore';
import { toast } from '@/components/ui/Toast';
import { UndoLine } from '@/components/ui/UndoLine';
import { troubleAction } from '@/lib/agent-trouble';
import { useDemo } from '@/lib/demo-context';
import { keyPauseAction } from '@/lib/developers-settings';
import { hostKeyExpiry, hostRunsLine, nextHostKeyName, workingHostKeys } from '@/lib/host-keys-ui';
import { useRead } from '@/lib/query-cache';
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
import { AI_SERVER_DOCS_URL, aiServerDownSince, aiServerHealth, backupAlert, backupLine, mainServerKey, modelHoldLine, serverUpdateStatus } from '@/lib/ai-server';
import { COMPANY_AI_SETUP_PATH } from '@/lib/setup/gate';
import { ServerUpdateGuide } from './AiServerUpdates';
import { ServerHealth } from './ServerHealth';
import { HostAgentsModal } from './HostAgentsModal';

/**
 * The server every agent runs on, in one line: whether it answers, when it last
 * reported, and what needs doing. Setting it up and changing it happen in the
 * full-screen setup (/setup/ai). Separate hosts stay available for older installs.
 */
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
  const server = useRead(aiServerReadFor(isDemoMode));
  const [serverBusy, setServerBusy] = useState(false);
  const keys = useMemo(() => {
    const standard = new Set(server.data?.keys.map((key) => key.id));
    return workingHostKeys(apiKeys, team).filter((key) => !standard.has(key.id));
  }, [apiKeys, team, server.data]);
  const serverKey = mainServerKey(server.data);
  const rivalKey = server.data?.keys.find((key) => key.heartbeat?.rival) ?? null;
  const rival = rivalKey?.heartbeat?.rival ?? null;
  const rivalKeyId = rivalKey?.id ?? null;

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
  const watchServer = active && !isDemoMode && !!serverKey;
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

  const beat = serverKey?.heartbeat ?? null;
  const health = aiServerHealth(server.data ?? null);
  // The AI account's trouble has one place to fix it. A server that is down comes first.
  const account = server.data?.heartbeat;
  const fix = account?.account && !account.down_since ? troubleAction(account.account) : null;
  const backup = server.data?.backup;
  // A late backup shows by itself, unless the server is down: then that is the news.
  const backupLate = aiServerDownSince(server.data) ? null : backupAlert(backup);
  const holdLine = modelHoldLine(beat?.model_hold);
  const update = serverKey && server.data ? serverUpdateStatus(serverKey, server.data.app_version) : null;
  const behind = update && ['Update available', 'Update failed', 'Version unknown'].includes(update.label) ? update : null;

  // Fixed when the dialog opens, so its title and key name stay put once the new key lists.
  const [settingUp, setSettingUp] = useState<{ title: string; keyName: string } | null>(null);

  const [editing, setEditing] = useState<ApiKey | null>(null);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);
  const [pausedHere, setPausedHere] = useState<string | null>(null);
  const [undoing, setUndoing] = useState(false);

  const setUp = () => {
    if (demoBlocked(isDemoMode)) return;
    setSettingUp({ title: keys.length ? 'Add another server' : 'Add a separate server', keyName: nextHostKeyName(keys) });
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
      <Card title="AI server" icon={<Server />} id="ai-server-card" bodyClassName="pb-1">
        <div id={ASSISTANT_SERVICE_ANCHOR} className="scroll-mt-6 divide-y divide-white/[0.06] border-t border-white/[0.06]">
          <div className="space-y-3 px-4 py-4 lg:px-5">
            {server.data && !serverKey ? (
              <AiServerLine headingId="ai-server-runtime" title="Not connected yet" status={null}
                line="Your agents and assistants run on one server of yours. Setup walks you through it."
                action={!isDemoMode && <Button size="sm" href={COMPANY_AI_SETUP_PATH}>Set up your AI</Button>} />
            ) : server.data ? (
              <AiServerLine headingId="ai-server-runtime" title="Server" status={health.status}
                line={<>
                  {health.line}{beat && !beat.down_since && ` Last report ${formatAgo(beat.reported_at, { midSentence: true })}.`}
                  {holdLine && <span className="mt-1 block">{holdLine}</span>}
                </>}
                action={!isDemoMode && (fix
                  ? <Button size="sm" variant="secondary" href={fix.href} {...(fix.external ? { target: '_blank', rel: 'noreferrer' } : {})}>{fix.label}</Button>
                  : <Button size="sm" variant="secondary" href={COMPANY_AI_SETUP_PATH}>{!beat ? 'Continue setup' : health.status === 'problem' ? 'Fix it' : 'Manage'}</Button>)} />
            ) : server.failed ? (
              <AiServerLine headingId="ai-server-runtime" title="Server" status={null} line={<span role="alert">Could not check the AI server.</span>}
                action={<Button variant="secondary" size="sm" onClick={server.reload}>Try again</Button>} />
            ) : (
              <AiServerLine headingId="ai-server-runtime" title="Server" status={null}
                line={<span role="status" aria-label="Checking the AI server" aria-busy="true"><Bone className="h-3 w-48 max-w-full" /></span>}
                action={<Bone className="h-7 w-28" />} />
            )}
            {backupLate && (
              <div role="alert" className="flex items-start gap-3 rounded-lg bg-amber-500/[0.10] px-4 py-3 text-sm text-zinc-100">
                <AlertTriangle size={15} className="mt-0.5 flex-shrink-0 text-amber-300" aria-hidden="true" />
                <p className="min-w-0 flex-1">{backupLate}</p>
              </div>
            )}
            {rival && (
              <div role="alert" className="flex flex-col gap-3 rounded-lg bg-amber-500/[0.10] px-4 py-3 text-sm text-zinc-100 sm:flex-row sm:items-start">
                <AlertTriangle size={15} className="mt-0.5 flex-shrink-0 text-amber-300" aria-hidden="true" />
                <p className="min-w-0 flex-1">
                  A second server tried to use this connection {formatAgo(rival.seen_at, { midSentence: true })}. Only one can.
                  {' '}If you moved, switch to it. Otherwise, stop the second server.
                </p>
                <Button size="sm" variant="secondary" className="self-start" disabled={serverBusy} onClick={() => void moveRuntime()}>Switch to it</Button>
              </div>
            )}
          </div>
          {behind && server.data && (
            <div className="px-4 py-4 lg:px-5">
              <AiServerLine title="Software" headingId="ai-server-software" status={null}
                badge={<Pill dot tone={behind.tone}>{behind.label}</Pill>} line={behind.line}
                action={<ServerUpdateGuide guide={behind.guide} version={server.data.app_version} />} />
            </div>
          )}
          <div className="px-4 py-4 lg:px-5">
            <AiServerLine title="Advanced" headingId="ai-server-options" status={null}
              line={(backup?.state === 'off' ? 'Backups are off. Open this to see how to turn them on.' : serverKey && backupLine(backup)) || 'Separate servers, backups and recovery.'}
              action={<Button id="ai-server-options-toggle" size="sm" variant="secondary" aria-expanded={optionsOpen} aria-controls="ai-server-options-panel"
                onClick={() => setOptions(optionsOpen ? 'closed' : 'open')}>{optionsOpen ? 'Hide' : 'Show'}</Button>} />
          </div>
          <div id="ai-server-options-panel" hidden={!optionsOpen} className="divide-y divide-white/[0.06] text-sm text-zinc-300">
            {serverKey && <ServerHealth heartbeat={beat} />}
            <div className="space-y-3 px-4 py-4 text-xs text-zinc-400 lg:px-5">
              {backup?.state === 'off' && <p>{backupLine(backup)}</p>}
              <p>Moving to a new computer? Keep the original backup passphrase, and restore your data before you start the server there.</p>
              <div className="flex flex-wrap gap-3">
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
        title={settingUp?.title ?? 'Add a separate server'} keyName={settingUp?.keyName ?? nextHostKeyName(keys)} />

      <HostAgentsModal apiKey={editing} onClose={() => setEditing(null)} />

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
