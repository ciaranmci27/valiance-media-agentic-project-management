'use client';

import { useMemo } from 'react';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { hasPermission, isModuleEnabled, type AccessContext } from '@/lib/access-control';
import { useRead, warmReads } from '@/lib/query-cache';
import { agentHealthRead } from '@/lib/use-agent-health';
import { useApp } from '@/lib/store';
import { workingHostKeys } from '@/lib/host-keys-ui';
import {
  agentTreeRead, agentsPauseDemoRead, agentsPauseRead, assistantServiceReadFor, chatConnectionsReadFor,
  myAssistantRead, myIdentitiesRead, runningAgentRunsRead,
} from '@/lib/reads';
import type { MyAssistantView } from '@/lib/assistant';
import { aiHomeAccess, aiHomeState, companyServerConnected, knownHostKeys, type AiHomeAccess, type AiHomeState } from '@/lib/ai-home';

/** Only the company chart. The shell already reads the personal card.
 * Chat discovery can signal an outage and waits for an actual visit. */
export function warmAgentDirectory(access: AiHomeAccess, demo: boolean) {
  if (!access.companyAgents) return;
  warmReads([
    agentTreeRead(demo), runningAgentRunsRead(demo),
    ...(demo ? [agentsPauseDemoRead] : [agentsPauseRead, agentHealthRead]),
  ]);
}

export function viewAccess(access: AccessContext | null | undefined, assistantsOn: boolean): AiHomeAccess {
  return aiHomeAccess({
    role: access?.role,
    agentsOn: isModuleEnabled(access, 'agents'),
    assistantsOn,
    manageAgents: hasPermission(access, 'agents.manage'),
    manageBudgets: hasPermission(access, 'agents.budgets'),
    manageSuggestions: hasPermission(access, 'suggestions.manage'),
  });
}

export interface AiHub {
  access: AiHomeAccess;
  assistant: MyAssistantView | null;
}

/** The shell needs access and identity only. Private drafts and activity load in their own views. */
export function useAiHub(): AiHub {
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  const agentsOn = isModuleEnabled(access, 'agents');
  const person = !!access?.role && access.role !== 'agent';
  const assistant = useRead(agentsOn && person && teamMemberId ? myAssistantRead(isDemoMode) : null).data ?? null;
  return useMemo(() => ({
    access: viewAccess(access, !!assistant?.agents_on && assistant.enabled),
    assistant,
  }), [access, assistant]);
}

/**
 * Where this person stands with AI (aiHomeState), for the AI screens: built
 * on the hub (the same assistant read the sidebar shares) plus the shared
 * reads each fact needs, loaded only for the people who may read them (an
 * Owner's connections, keys and service; the chart for people who manage
 * agents). Every screen reads the same cache entries, so nothing is fetched
 * twice. Not for the sidebar: it needs only useAiHub.
 */
export function useAiHomeState(hub: AiHub): AiHomeState {
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const role = access?.role ?? null;
  const owner = role === 'owner';
  const agentsOn = hub.access.entry;
  const manageAgents = hasPermission(access, 'agents.manage');
  const hasAssistant = agentsOn && hub.access.assistantContent && !!hub.assistant?.assistant;
  const identities = useRead(hasAssistant ? myIdentitiesRead(isDemoMode) : null).data ?? null;
  const connections = useRead(agentsOn && owner ? chatConnectionsReadFor(isDemoMode) : null).data ?? null;
  const tree = useRead(agentsOn && hub.access.companyAgents ? agentTreeRead(isDemoMode) : null).data ?? null;
  const service = useRead(agentsOn && owner && hub.access.assistantContent ? assistantServiceReadFor(isDemoMode) : null).data ?? null;
  const pause = useRead(agentsOn && role !== 'guest' ? (isDemoMode ? agentsPauseDemoRead : agentsPauseRead) : null).data ?? null;
  const hostKeys = useKnownHostKeys(agentsOn);

  return useMemo(() => aiHomeState({
    role,
    agentsOn,
    assistantsOn: hub.access.assistantContent,
    manageAgents,
    manageBudgets: hub.access.budgets,
    manageSuggestions: hub.access.suggestions,
    manageTeam: hasPermission(access, 'team.manage'),
    hireAgents: hasPermission(access, 'agents.hire'),
    isDemo: isDemoMode,
    assistant: hub.assistant?.assistant ? { state: hub.assistant.assistant.state, reason: hub.assistant.assistant.reason } : null,
    personalBots: hub.assistant ? hub.assistant.connections.length : null,
    identities,
    chatConnections: connections,
    companyAgents: tree?.agents ?? null,
    hostKeys,
    assistantService: service,
    pausedAt: pause?.paused_at ?? null,
  }), [role, agentsOn, hub.access, manageAgents, access, isDemoMode, hub.assistant, identities, connections, tree, hostKeys, service, pause]);
}

/**
 * The working AI server keys for company agents, from the store, as far as
 * this person knows them (knownHostKeys): null for anyone but an Owner, in
 * the demo (its agents read as running), and while the keys load or failed.
 */
function useKnownHostKeys(agentsOn = true) {
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const { apiKeys, team, loading, loadErrors } = useApp();
  const owner = access?.role === 'owner' && agentsOn;
  const failed = loadErrors.includes('apiKeys');
  return useMemo(() => knownHostKeys(() => workingHostKeys(apiKeys, team), { owner, demo: isDemoMode, loading, failed }),
    [apiKeys, team, owner, isDemoMode, loading, failed]);
}

/** Whether any AI server runs company agents (null while unknown): the one fact an agent's page needs, without the whole AI state. */
export function useCompanyServerConnected(): boolean | null {
  return companyServerConnected(useKnownHostKeys());
}
