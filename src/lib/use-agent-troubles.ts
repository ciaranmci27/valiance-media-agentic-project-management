'use client';

import { useEffect } from 'react';
import { isModuleEnabled } from '@/lib/access-control';
import { troubleHolds, type AgentTrouble, type ChatTrouble } from '@/lib/agent-trouble';
import { workspaceApi } from '@/lib/agent-workspace';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useRead, warmRead, type Read } from '@/lib/query-cache';
import { agentTroublesRead } from '@/lib/reads';

/** Chat bots that stopped receiving messages. Asked again after a minute, and at once when a chat app is changed here. */
export const chatTroublesRead: Read<{ bots: ChatTrouble[] }> = {
  key: 'chat-troubles',
  tables: ['chat_connections'],
  ttlMs: 60_000,
  load: () => workspaceApi<{ bots: ChatTrouble[] }>('/api/workspace/agents/chat-troubles'),
};

/** Whether this person's screens read what is wrong with agents. */
function useTroublesOn(): boolean {
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  return !isDemoMode && !!teamMemberId && access?.status === 'active' && isModuleEnabled(access, 'agents');
}

const NONE: ChatTrouble[] = [];

/** The chat bots of the agents this person sees that stopped receiving messages. The banner and the agents' pages share one read; the banner, which never leaves the page, asks again when someone comes back to it (watch). */
export function useChatTroubles({ watch = false }: { watch?: boolean } = {}): ChatTrouble[] {
  const on = useTroublesOn();
  const { data } = useRead(on ? chatTroublesRead : null);
  useEffect(() => {
    if (!on || !watch) return;
    const onFocus = () => void warmRead(chatTroublesRead);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [on, watch]);
  return data?.bots ?? NONE;
}

/** What is wrong with the agents this person sees. Every status asks here; one shared read, never a wait. */
export function useAgentTroubles(): (agentId: string | null | undefined) => AgentTrouble | null {
  const { data } = useRead(useTroublesOn() ? agentTroublesRead : null);
  return (agentId) => {
    const trouble = agentId ? data?.agents[agentId] : null;
    return trouble && troubleHolds(trouble) ? trouble : null;
  };
}
