'use client';

import { useCallback, useMemo } from 'react';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { useRead } from '@/lib/query-cache';
import { agentTreeRead, appChatsRead } from '@/lib/reads';
import { unavailableWords } from '@/components/chat/chat-ui';
import { openAsk } from '@/lib/chat/app-chat-client';
import { assistantLabel } from '@/lib/assistant';
import { useAiHomeState, useAiHub } from '@/lib/use-ai-hub';
import type { AppChatAgent } from '@/lib/chat/app-chat';

/**
 * What the AI guides read about this viewer, all from the reads AI Agents
 * already shares. Their assistant, access, AI server, chat apps, agents
 * they may message and the lead agent's name. Every name on the
 * guides comes from here, at render, never from the code.
 */
export function useAiGuide() {
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  const hub = useAiHub();
  const state = useAiHomeState(hub);
  // Real chats, for a person with AI agents on (AskHost's own rule). The demo's chat has nothing to read here.
  const canChat = !!teamMemberId && !!access && access.role !== 'agent' && isModuleEnabled(access, 'agents') && !isDemoMode;
  const chats = useRead(canChat ? appChatsRead(false) : null);
  const tree = useRead(hub.access.companyAgents ? agentTreeRead(isDemoMode) : null).data ?? null;

  const agents = useMemo(() => (chats.data ?? []).map((chat) => chat.agent), [chats.data]);
  const companyAgents = useMemo(() => agents.filter((agent) => agent.kind === 'company'), [agents]);
  const available = useMemo(() => companyAgents.filter(agent => !unavailableWords(agent)), [companyAgents]);
  const myAssistantChat = agents.find((agent) => agent.kind === 'assistant') ?? null;

  // The lead agent: the top of the chart that others report to (people who read the chart), independent of who can answer now.
  const lead = useMemo<{ id: string | null; name: string } | null>(() => {
    const top = (tree?.agents ?? [])
      .filter((agent) => !agent.retired_at && agent.depth === 0 && agent.report_ids.length > 0)
      .sort((a, b) => b.report_ids.length - a.report_ids.length)[0];
    return top ? { id: top.id, name: top.name } : null;
  }, [tree]);
  const recommended = available.find(agent => agent.id === lead?.id) ?? available[0];

  const assistant = hub.access.assistantContent ? hub.assistant?.assistant ?? null : null;
  const word = assistantLabel(hub.assistant?.label);

  /** Opens the in-app chat with these words typed: to one agent, or on the chooser. */
  const ask = useCallback((text: string, agentId?: string | null) => {
    openAsk(agentId ? { agentId, text, context: null } : { choose: true, text, context: null });
  }, []);

  return {
    hub,
    state,
    isDemo: isDemoMode,
    isOwner: access?.role === 'owner',
    canManage: hasPermission(access, 'agents.manage'),
    canHire: state.canHire,
    canChat,
    chatsLoading: canChat && chats.loading && !chats.data,
    chatsFailed: canChat && chats.failed && !chats.data,
    reloadChats: chats.reload,
    /** The person's own assistant (null without one, or with assistants off). */
    assistant,
    /** The assistant as chat knows it (to open its conversation), when it is reachable. */
    assistantChat: myAssistantChat && !unavailableWords(myAssistantChat) ? myAssistantChat : null,
    /** What the workspace calls an assistant ("Assistant" when it names none). */
    word,
    companyAgents,
    available,
    recommended,
    lead,
    ask,
  };
}

export type AiGuideData = ReturnType<typeof useAiGuide>;
export type GuideAgent = AppChatAgent;

/** "an Assistant", "a Helper": the article for the workspace's word. */
export function withArticle(word: string): string {
  return `${/^[aeiou]/i.test(word) ? 'an' : 'a'} ${word.toLowerCase()}`;
}
