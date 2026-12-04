'use client';

import { useMemo, useState } from 'react';
import { Ban, PauseCircle, Pencil, PlayCircle, Plus, Server } from 'lucide-react';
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
import { useRead } from '@/lib/query-cache';
import { assistantSettingsReadFor, hostKeyAgentsRead } from '@/lib/reads';
import { isModuleEnabled } from '@/lib/access-control';
import { useAuth } from '@/lib/auth-context';
import { AssistantsConnection } from '@/components/settings/assistants/AssistantsConnection';
import { ASSISTANT_SERVICE_ANCHOR } from '@/lib/assistant';
import { AiServerLine, type AiServerStatus } from './AiServerLine';
import { useApp } from '@/lib/store';
import { formatAgo, formatDay } from '@/lib/time-format';
import type { ApiKey } from '@/lib/types';
import { AgentServerDialog } from './AgentServerDialog';
import { HostAgentsModal } from './HostAgentsModal';

/**
 * The AI server (Owners): the server that runs your agents and assistants,
 * one concept on one card, in AI > Setup (and on Company AI > Agents while
 * company agents have none). This app keeps their work and settings; the AI
 * server runs the AI. Two connections, one status line each, because each
 * is its own key today: company agents (agents.host keys) and assistants
 * (the assistants.provision key, AssistantsConnection).
 *
 * Company agents: "Set up AI server" (then "Add another server") opens
 * AgentServerDialog: tick the agents (or every assistant), Make key, copy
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

  const setUpButton = (variant: 'primary' | 'secondary', label: string) => (
    <Button size="sm" variant={variant} icon={<Plus size={14} aria-hidden="true" />} onClick={setUp}>{label}</Button>
  );

  // Connected once a working key has been used; a key never used waits for its server.
  const agentsStatus: AiServerStatus = keys.length === 0 ? 'none' : keys.some((k) => k.last_used_at && !k.paused_at) ? 'connected' : 'waiting';
  const agentsLine = keys.length === 0
    ? 'Tick the agents it runs and make its key. One key covers every agent on that server.'
    : `${keys.length} server ${keys.length === 1 ? 'key' : 'keys'}. Each runs the agents ticked on it.`;

  const companyAgents = (
    <>
      <div className="px-4 py-3 lg:px-5">
        <AiServerLine headingId="ai-server-agents" title="Company agents" status={agentsStatus} line={agentsLine}
          action={keys.length === 0 ? setUpButton('primary', 'Set up AI server') : setUpButton('secondary', 'Add another server')} />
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
        id="ai-server"
        description="The server that runs your agents and assistants. This app keeps their work and settings; your AI server runs the AI."
        bodyClassName="pb-1"
      >
        <div className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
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
