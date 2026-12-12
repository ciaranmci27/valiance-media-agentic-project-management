'use client';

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
import { assistantSettingsReadFor, hostKeyAgentsRead } from '@/lib/reads';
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
import { aiServerReadFor } from '@/lib/reads';
import { AI_SERVER_DOCS_URL, aiServerDownSince, backupAlert, backupLine, modelHoldLine } from '@/lib/ai-server';
import { HostAgentsModal } from './HostAgentsModal';

/**
 * The AI server (Owners): the server that runs your agents and assistants,
 * one concept on one card, in AI > Setup (and on Company AI > Agents while
 * company agents have none). This app keeps their work and settings; the AI
 * server runs the AI. Two connections, one status line each, because each
 * is its own key today: company agents (agents.host keys) and assistants
 * (the assistants.provision key, AssistantsConnection).
 *
 * Company agents: the setup wizard's "I have my own" opens
 * AgentServerDialog (a host key for agents connected by hand): tick the agents (or every assistant), Make key, copy
 * the key once. Each working server key is a row: what it runs (PUT
 * /api/workspace/api-keys/{id}/agents, the app's PUT
 * /api/v1/api-keys/{id}/agents), when it was last used and when it expires,
 * Tick agents on a key that runs none, and Edit agents, Pause or Resume, and
 * Revoke. Settings > Developers shows the same on the key.
 */
export function AiServerCard() {
  const { apiKeys, team, setApiKeyPaused, revokeApiKey } = useApp();
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const keys = useMemo(() => workingHostKeys(apiKeys, team), [apiKeys, team]);
  const assistantSettings = useRead(assistantSettingsReadFor(isDemoMode)).data;
  const assistantsOn = isModuleEnabled(access, 'agents') && assistantSettings?.enabled === true;
  const [shown, setShown] = useState(SHOW_MORE_STEP);
  // The AI server key and the runtime's heartbeat (the setup wizard and the health line).
  const server = useRead(aiServerReadFor(isDemoMode));
  const [wizard, setWizard] = useState<{ startAt: number; secret?: string } | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [serverBusy, setServerBusy] = useState(false);
  const serverKey = server.data?.keys[0] ?? null;
  const rival = server.data?.keys.find((key) => key.heartbeat?.rival)?.heartbeat?.rival ?? null;
  const rivalKeyId = server.data?.keys.find((key) => key.heartbeat?.rival)?.id ?? null;

  // Replace key: a new AI server key, then the old one revoked with every key it collected; the setup shows the new one once.
  const replaceKey = async () => {
    if (!serverKey) return;
    setServerBusy(true);
    try {
      const made = await workspaceApi<{ secret: string }>('/api/workspace/ai-server/key', { method: 'POST', body: { replace_key_id: serverKey.id } });
      invalidateTables(['api_keys']);
      setWizard({ startAt: 1, secret: made.secret });
      server.reload();
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not replace the key');
    } finally {
      setServerBusy(false);
      setReplacing(false);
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
  const serverKeyed = (server.data?.keys.length ?? 0) > 0;
  // With no AI server key yet the wizard opens by itself, and stays open once the key it makes lists.
  const firstRun = !!server.data && !serverKeyed;
  useEffect(() => { if (firstRun && !isDemoMode) setWizard((open) => open ?? { startAt: 0 }); }, [firstRun, isDemoMode]);
  const showWizard = !isDemoMode && (wizard !== null || firstRun);
  const health = aiServerHealth(server.data ?? null);
  // Backups: a second sentence on the Runtime line, and the amber warning when late (not while it is down: that says enough).
  const backupWords = backupLine(server.data?.backup);
  const backupLate = aiServerDownSince(server.data) ? null : backupAlert(server.data?.backup);
  const docsUrl = server.data?.backup.state === 'off' ? `${AI_SERVER_DOCS_URL}#backups` : AI_SERVER_DOCS_URL;
  // A newer model it holds back from: one more line under the Runtime line.
  const holdLine = modelHoldLine(server.data?.heartbeat?.model_hold);
  const runtimeLine = backupWords ? `${health.line} ${backupWords}` : health.line;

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
    ? 'Agents set to run on the AI server join it once it is set up. A server of your own gets its key from the setup, under "I have my own".'
    : `${keys.length} server ${keys.length === 1 ? 'key' : 'keys'}. Each runs the agents ticked on it.`;

  const companyAgents = (
    <>
      <div className="px-4 py-3 lg:px-5">
        <AiServerLine headingId="ai-server-agents" title="Company agents" status={agentsStatus} line={agentsLine} />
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
        description="The server that runs your agents and assistants. This app keeps their work and settings; your AI server runs the AI."
        bodyClassName="pb-1"
      >
        <div className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
          <div className="px-4 py-4 lg:px-5">
            {showWizard ? (
              <AiServerSetup key={wizard?.secret ?? 'setup'} view={server.data ?? null} reload={server.reload} startAt={wizard?.startAt ?? 0} initialSecret={wizard?.secret} onHostKey={setUp}
                onDone={() => { setWizard(null); server.reload(); }} />
            ) : server.data ? (
              <AiServerLine headingId="ai-server-runtime" title="Runtime" status={health.status} line={holdLine ? <>{runtimeLine}<span className="mt-0.5 block">{holdLine}</span></> : runtimeLine}
                action={isDemoMode ? undefined : <>
                  <a href={docsUrl} target="_blank" rel="noreferrer" className="rounded text-xs font-medium text-zinc-300 underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">How it works</a>
                  <Button size="sm" variant="secondary" onClick={() => setWizard({ startAt: health.status === 'connected' ? 0 : 4 })}>{health.status === 'connected' ? 'Set up again' : 'Check'}</Button>
                  {serverKey && <RowActionsMenu label="More for the AI server" actions={[{ label: 'Replace key', icon: <KeyRound size={14} aria-hidden="true" />, onClick: () => setReplacing(true) }]} />}
                </>} />
            ) : server.failed ? (
              <AiServerLine headingId="ai-server-runtime" title="Runtime" status={null} line={<span role="alert">Could not check the AI server.</span>}
                action={<Button variant="secondary" size="sm" onClick={server.reload}>Try again</Button>} />
            ) : (
              <span className="block h-3 w-48 animate-pulse rounded bg-white/[0.05] motion-reduce:animate-none" aria-hidden="true" />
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
                  Another server is using this key. It was turned away {formatAgo(rival.seen_at, { midSentence: true })} because a server is already running on it.
                  {' '}If you moved to a new server, move the key to it; otherwise stop the other one.
                </p>
                <Button size="sm" variant="secondary" className="self-start" disabled={serverBusy} onClick={() => void moveRuntime()}>Move to this server</Button>
              </div>
            )}
          </div>
          <div>{companyAgents}</div>
          <div id={ASSISTANT_SERVICE_ANCHOR} className="scroll-mt-6 px-4 py-3 lg:px-5">
            <AssistantsConnection assistantsOn={assistantsOn} />
          </div>
        </div>
      </Card>

      <AgentServerDialog isOpen={!!settingUp} onClose={() => setSettingUp(null)}
        title={settingUp?.title ?? 'Set up AI server'} keyName={settingUp?.keyName ?? nextHostKeyName(keys)} />

      <HostAgentsModal apiKey={editing} onClose={() => setEditing(null)} />

      <ConfirmDialog
        isOpen={replacing}
        onClose={() => setReplacing(false)}
        onConfirm={() => void replaceKey()}
        title="Replace the AI server key?"
        message="A new key is made and shown once. The old key stops at once, with every agent key it collected: put the new key in your server's .env and restart it, and it collects new agent keys within a minute."
        confirmLabel="Replace key"
        variant="danger"
      />

      <ConfirmDialog
        isOpen={!!revoking}
        onClose={() => setRevoking(null)}
        onConfirm={() => {
          if (!revoking) return;
          revokeApiKey(revoking.id);
          toast('success', `${revoking.name} revoked`);
          setRevoking(null);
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
            <button type="button" onClick={read.reload} className="rounded font-medium text-zinc-200 underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">Try again</button>
          </p>
        ) : !read.data ? (
          <span className="mt-1.5 block h-3 w-40 animate-pulse rounded bg-white/[0.05] motion-reduce:animate-none" aria-hidden="true" />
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
        {read.data && running === 0 && !read.data.all_assistants && <Button size="sm" variant="secondary" onClick={onTickAgents}>Tick agents</Button>}
        <RowActionsMenu actions={actions} label={`Actions for ${apiKey.name}`} />
      </div>
    </li>
  );
}
