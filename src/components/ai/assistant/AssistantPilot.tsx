'use client';

import { useEffect, useRef, useState } from 'react';
import { Bone, Skeleton } from '@/components/ui/Skeleton';
import { Button } from '@/components/ui/Button';
import { Card, CardActions } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Pill } from '@/components/ui/Pill';
import { workspaceApi } from '@/lib/agent-workspace';
import { aiHomeHref } from '@/lib/ai-home';
import type { AssistantPilotView } from '@/lib/api/assistant-pilot';
import { useAuth } from '@/lib/auth-context';
import { openAsk } from '@/lib/chat/app-chat-client';
import { useDemo } from '@/lib/demo-context';
import { ICONS } from '@/lib/icons';
import { invalidateTables, setReadData, useRead, type Read } from '@/lib/query-cache';
import { APP_CHAT_TABLES } from '@/lib/reads';

const path = '/api/workspace/assistant/pilot';

export function assistantPilotRead(memberId: string): Read<AssistantPilotView> {
  return {
    key: `assistant-pilot:${memberId}`, ttlMs: 15_000,
    tables: [...APP_CHAT_TABLES, 'team_members', 'api_keys', 'assistant_preferences', 'assistant_key_support', 'business_settings'],
    load: () => workspaceApi<AssistantPilotView>(path),
  };
}

const details: Record<AssistantPilotView['state'], string> = {
  off: 'Turn on personal assistants before trying yours.',
  missing: 'Start with your own assistant. This leaves everyone else on your team as they are.',
  manual: 'Your assistant uses a separate installation. You can keep chatting as usual. This check is for assistants managed by PM.',
  connecting: 'PM is waiting for your AI server to confirm task search. Check its connection and version, then check again.',
  paused: 'Your assistant is on hold. Check its status before sending a question.',
  no_access: 'Your assistant needs permission to read your tasks. Review access or skip this check.',
  available: 'Send a private question in PM about what needs your attention today. Your assistant will be asked to read your tasks without changing anything. This check is optional.',
  waiting: 'Your question is in PM chat. Waiting for your assistant to check your tasks and reply.',
  looked_up: 'PM confirmed a task lookup. Waiting for a reply in the same chat.',
  unverified: 'A reply arrived, but PM could not confirm a matching task lookup with current access. Check your AI server version and try again.',
  expired: 'PM did not see a complete answer in time. Check your chat before trying again.',
  verified: 'PM confirmed a task lookup and a reply to this question. Read the answer in your private chat.',
};

export function AssistantPilot({ onReady }: { onReady: (ready: boolean) => void }) {
  const { teamMemberId, access } = useAuth();
  const { isDemoMode } = useDemo();
  const read = teamMemberId && access?.role === 'owner' && !isDemoMode ? assistantPilotRead(teamMemberId) : null;
  const { data, failed, reload, revalidating, refreshFailed } = useRead(read);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const sending = useRef(false);
  const Chat = ICONS.chats;
  useEffect(() => { onReady(!!data?.ready); }, [data?.ready, onReady]);

  if (!read) return isDemoMode ? (
    <Card title="Try your assistant" icon={<Chat />}>
      <p className="text-sm text-zinc-400">Use your own workspace to try a private task lookup. The demo cannot verify a reply.</p>
    </Card>
  ) : null;
  if (failed) return <EmptyState framed variant="error" title="Couldn’t check your assistant" description="Check your connection and try again." onRetry={reload} />;
  if (!data) return (
    <Card mobileActionRow title="Try your assistant" icon={<Chat />} action={<Bone className="h-8 w-36 rounded-lg" />}>
      <Skeleton label="Checking your assistant"><Bone className="h-4 w-2/3 max-w-md" /></Skeleton>
    </Card>
  );

  const { state, agent_id, message_id } = data;
  const send = async () => {
    if (!teamMemberId || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError('');
    try {
      if (state === 'missing') {
        await workspaceApi('/api/workspace/agents/personal', { method: 'POST', body: { person_id: teamMemberId } });
        invalidateTables(['team_members']);
        reload();
      } else {
        const result = await workspaceApi<AssistantPilotView>(path, { method: 'POST', body: { agent_id, after: message_id } });
        setReadData(read, () => result);
        if (result.message_id && result.agent_id) {
          invalidateTables(APP_CHAT_TABLES);
          openAsk({ agentId: result.agent_id, context: null });
        }
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Couldn’t confirm this request. Check your connection and try again.');
      reload();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  const waiting = state === 'waiting' || state === 'looked_up';
  const retry = state === 'unverified' || state === 'expired';
  return (
    <Card mobileActionRow title="Try your assistant" icon={<Chat />}
      afterTitle={data.ready ? <Pill tone="good" dot>Verified</Pill> : waiting ? <Pill tone="waiting" dot>Waiting</Pill> : undefined}
      action={state !== 'manual' && state !== 'off' && <CardActions>
        {message_id && agent_id && <Button variant="secondary" size="sm" onClick={() => openAsk({ agentId: agent_id, context: null })}>Open chat</Button>}
        {!refreshFailed && (waiting || state === 'connecting') && <Button variant="ghost" size="sm" disabled={revalidating} onClick={reload}>
          {revalidating ? 'Checking' : 'Check again'}
        </Button>}
        {(state === 'paused' || state === 'no_access') && (
          <Button variant="secondary" size="sm" href={aiHomeHref('assistant', { view: 'settings' })}>Assistant settings</Button>
        )}
        {(state === 'available' || state === 'missing' || retry) && (
          <Button size="sm" disabled={busy} onClick={send}>
            {state === 'missing' ? busy ? 'Creating' : 'Create my assistant' : busy ? 'Sending' : retry ? 'Ask again' : 'Ask about my tasks'}
          </Button>
        )}
      </CardActions>}>
      <p role="status" className="text-sm text-zinc-300">{details[state]}</p>
      {refreshFailed && <EmptyState compact variant="error" title="Could not refresh the check" description="Showing the last known result." onRetry={reload} />}
      {error && <p role="alert" className="mt-2 text-sm text-red-300">{error}</p>}
    </Card>
  );
}
