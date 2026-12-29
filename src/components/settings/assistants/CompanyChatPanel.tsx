'use client';

import { chatConnectionsRead } from '@/lib/reads';
import { useInstantSave } from '@/components/ui/useInstantSave';
import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, Trash2 } from 'lucide-react';
import Modal from '@/components/ui/Modal';
import { IconButton } from '@/components/ui/IconButton';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { Select, type SelectOption } from '@/components/ui/inputs/Select';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { toast } from '@/components/ui/Toast';
import { useApp } from '@/lib/store';
import { workspaceApi } from '@/lib/agent-workspace';
import { invalidateTables, setReadData } from '@/lib/query-cache';
import type { ChatConnectionView, ChatListenMode } from '@/lib/chat/types';
import { demoBlocked } from './demo';

const LISTEN_OPTIONS: SelectOption[] = [
  { value: 'mentions', label: 'When mentioned', detail: 'Answers when someone mentions the bot or the agent' },
  { value: 'all', label: 'Reads everything', detail: 'Reads the whole group to understand it, and still answers only when mentioned' },
];

/** Where a private chat's id comes from, per provider, when it cannot be found by name. */
const FIND_ID_HINT: Record<string, string> = {
  telegram: 'For a private group, mention the bot there first. Then choose the group from Seen recently.',
  discord: 'Mention the bot in the channel once, then pick it from the ones it saw recently.',
  slack: 'For a private channel, invite the bot first, then enter the channel name.',
};

/**
 * Choose who replies by default, with optional group or channel overrides.
 * Just connected (`justAdded`), it opens on who answers: a bot with no agent
 * answers nobody.
 */
export function CompanyChatPanel({ connection, isDemo = false, justAdded = false }: { connection: ChatConnectionView; isDemo?: boolean; justAdded?: boolean }) {
  const { team } = useApp();
  const [choosing, setChoosing] = useState(justAdded && connection.agents.length === 0);
  const [busy, setBusy] = useState<string | null>(null);
  const choices = useInstantSave<string>('chat-connections');
  const [channel, setChannel] = useState('');
  const [channelAgent, setChannelAgent] = useState('');
  const [listen, setListen] = useState<ChatListenMode>('mentions');
  const [channelError, setChannelError] = useState<string | null>(null);
  const [groupsOpen, setGroupsOpen] = useState(false);
  const groupsId = `chat-routes-${connection.id}`;
  const routesLabel = connection.provider === 'telegram' ? 'Groups' : 'Channels';
  const handle = connection.bot_handle || `the ${connection.provider_label} bot`;

  const base = `/api/workspace/chat-connections/${connection.id}`;
  const agentOptions: SelectOption[] = connection.agents.map((agent) => ({ value: agent.id, label: agent.name }));
  const agentName = (id: string) => connection.agents.find((agent) => agent.id === id)?.name ?? 'Agent';
  const fallback = connection.agents.find((agent) => agent.is_default);

  const save = async (key: string, path: string, method: 'POST' | 'PATCH' | 'DELETE', body?: unknown, done?: string) => {
    if (demoBlocked(isDemo)) return false;
    setBusy(key);
    try {
      await workspaceApi<ChatConnectionView>(`${base}${path}`, { method, ...(body === undefined ? {} : { body }) });
      invalidateTables(['chat_connections']);
      if (done) toast('success', done);
      return true;
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : 'Could not save. Try again.';
      if (key === 'add-channel') setChannelError(message);
      else toast('error', message);
      return false;
    } finally {
      setBusy(null);
    }
  };

  const reroute = (route: ChatConnectionView['channels'][number], patch: { agent_id: string } | { listen: ChatListenMode }) => {
    if (demoBlocked(isDemo)) return;
    const [[field, value]] = Object.entries(patch);
    void choices.save(`${route.id}:${field}`, value, async () => {
      await workspaceApi<ChatConnectionView>(`${base}/channels/${route.id}`, { method: 'PATCH', body: patch });
      setReadData(chatConnectionsRead, (rows) => (rows ?? []).map((row) => (row.id !== connection.id ? row
        : { ...row, channels: row.channels.map((item) => (item.id === route.id ? { ...item, ...patch } : item)) })));
      invalidateTables(['chat_connections']);
    });
  };

  const addChannel = async () => {
    const agent = channelAgent || fallback?.id || connection.agents[0]?.id;
    if (!channel.trim()) return setChannelError('Name the channel, or paste its id.');
    if (!agent) return setChannelError('Pick the agent that answers first.');
    setChannelError(null);
    if (await save('add-channel', '/channels', 'POST', { channel: channel.trim(), agent_id: agent, listen }, 'Channel mapped')) {
      setChannel('');
      setListen('mentions');
    }
  };

  return (
    <div className="@container mt-4 space-y-4 border-t border-white/[0.06] pt-4 wrap-anywhere">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {fallback ? (
          <p className="flex min-w-0 grow basis-60 items-start gap-2 text-sm text-zinc-200">
            <CheckCircle2 size={15} className="mt-0.5 flex-shrink-0 text-emerald-300" aria-hidden="true" />
            <span><span className="font-medium">{fallback.name}</span> answers messages to {handle}.{connection.agents.length > 1 ? ` Mention another agent to reach it.` : ''}</span>
          </p>
        ) : (
          <p className="grow basis-60 text-sm text-zinc-300">Pick the agent that answers messages to {handle}.</p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => { if (!demoBlocked(isDemo)) setChoosing(true); }}>
            {connection.agents.length ? 'Change agents' : 'Pick the agent'}
          </Button>
          <Button size="sm" variant="secondary" aria-expanded={groupsOpen} aria-controls={groupsOpen ? groupsId : undefined}
            onClick={() => setGroupsOpen((open) => !open)}>
            {routesLabel}{connection.channels.length ? ` (${connection.channels.length})` : ' (optional)'}
            <ChevronDown size={14} aria-hidden="true" className={`motion-safe:transition-transform ${groupsOpen ? 'rotate-180' : ''}`} />
          </Button>
        </div>
      </div>

      {groupsOpen && (
        <div id={groupsId} className="space-y-3 border-t border-white/[0.06] pt-4">
          <p className="text-sm text-zinc-300">Add the bot to a {connection.provider === 'telegram' ? 'group' : 'channel'}, then choose which agent answers there.</p>
          {connection.channels.length > 0 && (
            <ul className="divide-y divide-white/[0.06]">
              {connection.channels.map((route) => (
                <li key={route.id} className="flex flex-col gap-2 py-2 @[36rem]:flex-row @[36rem]:items-center">
                  <div className="min-w-0 @[36rem]:w-40">
                    <p className="truncate text-sm text-zinc-100">{route.channel_name ?? route.channel_id}</p>
                  </div>
                  <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2">
                    <div className="min-w-0"><Select ariaLabel={`Agent for ${route.channel_name ?? route.channel_id}`} value={choices.value(`${route.id}:agent_id`, route.agent_id)} options={agentOptions}
                      onChange={(value) => reroute(route, { agent_id: value })} /></div>
                    <div className="min-w-0"><Select ariaLabel={`What ${agentName(route.agent_id)} hears in ${route.channel_name ?? route.channel_id}`} value={choices.value(`${route.id}:listen`, route.listen)} options={LISTEN_OPTIONS}
                      onChange={(value) => reroute(route, { listen: value as ChatListenMode })} /></div>
                    <IconButton size="sm" tone="danger" icon={<Trash2 />} disabled={busy === route.id}
                      label={`Unmap ${route.channel_name ?? route.channel_id}`}
                      onClick={() => void save(route.id, `/channels/${route.id}`, 'DELETE', undefined, 'Channel unmapped')} />
                  </div>
                </li>
              ))}
            </ul>
          )}
          <form className="grid grid-cols-1 items-start gap-3 @[24rem]:grid-cols-2 @[40rem]:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)_auto]" onSubmit={(event) => { event.preventDefault(); void addChannel(); }}>
            <TextInput aria-label="Group or channel" placeholder={connection.provider === 'telegram' ? 'Group name' : 'Channel name, like #general'} value={channel}
              onChange={(value) => { setChannel(value); setChannelError(null); }} />
            <Select ariaLabel="Agent for the new channel" value={channelAgent || fallback?.id || ''} options={agentOptions} placeholder="Agent"
              disabled={connection.agents.length === 0} onChange={setChannelAgent} />
            <Select ariaLabel="What it hears in the new channel" value={listen} options={LISTEN_OPTIONS} onChange={(value) => setListen(value as ChatListenMode)} />
            <Button type="submit" variant="secondary" disabled={busy === 'add-channel'}>{busy === 'add-channel' ? 'Adding' : 'Add'}</Button>
          </form>
          {channelError && <p className="text-sm text-red-300" role="alert">{channelError}</p>}
          {(connection.recent_channels ?? []).length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-zinc-400">Seen recently</span>
              {(connection.recent_channels ?? []).map((recent) => (
                <Button key={recent.id} type="button" size="sm" variant="secondary" className="max-w-full"
                  onClick={() => { setChannel(recent.id); setChannelError(null); }} aria-label={`Use ${recent.name ?? recent.id}`}>
                  <span className="truncate">{recent.name ?? recent.id}</span>
                </Button>
              ))}
            </div>
          )}
          {FIND_ID_HINT[connection.provider] && <p className="text-xs text-zinc-400">{FIND_ID_HINT[connection.provider]}</p>}
        </div>
      )}

      <ChooseAgentsDialog
        isOpen={choosing}
        connection={connection}
        candidates={connection.candidates
          ?? team.filter((member) => member.role === 'agent' && !member.delegate_of && member.status !== 'suspended').map((member) => ({ id: member.id, name: member.name, can_act_for: true }))}
        onClose={() => setChoosing(false)}
      />
    </div>
  );
}

type Candidate = { id: string; name: string; can_act_for: boolean };

/** Which company agents the connection reaches, and the default among them. */
function ChooseAgentsDialog({ isOpen, connection, candidates, onClose }: {
  isOpen: boolean;
  connection: ChatConnectionView;
  candidates: Candidate[];
  onClose: () => void;
}) {
  return (
    <Modal isOpen={isOpen} onClose={onClose} title={`Who answers ${connection.bot_handle || connection.display_name}`} size="md">
      {isOpen && <ChooseAgents connection={connection} candidates={candidates} onClose={onClose} />}
    </Modal>
  );
}

function ChooseAgents({ connection, candidates, onClose }: { connection: ChatConnectionView; candidates: Candidate[]; onClose: () => void }) {
  const [picked, setPicked] = useState<string[]>(() => connection.agents.map((agent) => agent.id));
  const [fallback, setFallback] = useState<string>(() => connection.agents.find((agent) => agent.is_default)?.id ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Agents already on it stay listed even if the team list has not loaded them.
  const rows = useMemo(() => {
    const byId = new Map<string, Candidate>(candidates.map((agent) => [agent.id, agent]));
    for (const agent of connection.agents) if (!byId.has(agent.id)) byId.set(agent.id, { id: agent.id, name: agent.name, can_act_for: true });
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [candidates, connection.agents]);
  const defaultId = picked.includes(fallback) ? fallback : picked[0] ?? '';
  // Taking an agent off takes its channel mappings with it: say which, before saving.
  const unmapped = connection.agents.filter((agent) => !picked.includes(agent.id)).map((agent) => ({
    name: agent.name,
    channels: connection.channels.filter((route) => route.agent_id === agent.id).map((route) => route.channel_name ?? route.channel_id),
  })).filter((entry) => entry.channels.length > 0);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await workspaceApi<ChatConnectionView>(`/api/workspace/chat-connections/${connection.id}/agents`, { method: 'PUT', body: { agent_ids: picked, default_agent_id: defaultId || null } });
      invalidateTables(['chat_connections']);
      toast('success', 'Agents saved');
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save. Try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {rows.length === 0 ? (
        <p className="rounded-lg bg-white/[0.03] px-3 py-2 text-sm text-zinc-400">No company agents yet. Choose New in AI Agents to create one.</p>
      ) : (
        <ul className="max-h-72 space-y-1 overflow-y-auto">
          {rows.map((agent) => {
            const blocked = !agent.can_act_for && !picked.includes(agent.id);
            return (
              <li key={agent.id} className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-white/[0.03]">
                <Checkbox
                  checked={picked.includes(agent.id)}
                  disabled={blocked}
                  onChange={(checked) => setPicked((prev) => (checked ? [...prev, agent.id] : prev.filter((id) => id !== agent.id)))}
                  label={agent.name}
                  description={agent.can_act_for ? undefined : 'Needs "Act for a person" in its Settings'}
                />
                {!agent.can_act_for && (
                  <Button size="sm" variant="ghost" href={`/ai/agents/${agent.id}?tab=access`}>Open Settings</Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {/* One agent answers everything: only several need telling apart. */}
      {picked.length > 1 && (
        <Select label="Answers when nobody is named" value={defaultId} options={picked.map((id) => ({ value: id, label: rows.find((agent) => agent.id === id)?.name ?? 'Agent' }))}
          onChange={setFallback} helperText="Direct messages, and mentions in a group with no agent of its own." />
      )}
      {unmapped.length > 0 && (
        <p role="note" className="flex items-start gap-2 rounded-lg bg-amber-500/[0.12] px-3 py-2 text-sm text-zinc-200">
          <AlertTriangle size={14} className="mt-0.5 flex-shrink-0 text-amber-300" aria-hidden="true" />
          <span>{unmapped.map((entry) => `Removing ${entry.name} unmaps ${entry.channels.join(', ')}`).join('. ')}.</span>
        </p>
      )}
      {error && <p role="alert" className="rounded-lg bg-red-500/[0.12] px-3 py-2 text-sm text-red-300">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
        <Button onClick={() => { void save(); }} disabled={saving}>{saving ? 'Saving' : 'Save agents'}</Button>
      </div>
    </div>
  );
}
