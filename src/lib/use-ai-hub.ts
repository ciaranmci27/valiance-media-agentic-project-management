'use client';

import { useMemo } from 'react';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { useRead } from '@/lib/query-cache';
import { useApp } from '@/lib/store';
import { workingHostKeys } from '@/lib/host-keys-ui';
import {
  agentTreeRead, agentsPauseDemoRead, agentsPauseRead, assistantServiceReadFor, chatConnectionsReadFor, myAssistantActivityRead, myAssistantRead, myIdentitiesRead,
  unreadAgentSubjectsRead, unreadNotificationsRead,
} from '@/lib/reads';
import { useNeedsYou } from '@/lib/use-needs-you';
import type { AgentNeedsYou } from '@/lib/agents-tab';
import type { AssistantDraft, MyAssistantView } from '@/lib/assistant';
import {
  aiHomeAccess, aiHomeState, budgetHubItems, companyHubItems, companyServerConnected, knownHostKeys, hubCount, hubOrder, myHubItems, myNeeds, unreadAgentUpdates,
  type AiHomeAccess, type AiHomeState, type HubItem,
} from '@/lib/ai-home';

export interface AiHub {
  access: AiHomeAccess;
  /** The person's assistant view (label, on or off, their assistant); null until it loads or when it does not apply. */
  assistant: MyAssistantView | null;
  /** Company AI's Needs you: the Agents Needs you answer (questions, approvals, stuck work, reviews, suggestions). */
  company: { needs: AgentNeedsYou; items: HubItem[] };
  /**
   * Your assistant's Needs you: what waits on this person. For someone who
   * manages agents (and so sees Company AI's Needs you) only what is asked
   * of them by name, their stuck tasks and their assistant's drafts; the
   * rest is Company AI's (myNeeds, addressedOnly).
   */
  mine: { needs: AgentNeedsYou; drafts: AssistantDraft[]; items: HubItem[] };
  /** Both lists as one, each thing once, in hub order: what Notifications lists as Needs you and the bell counts. */
  all: HubItem[];
  /** Needs you: both lists, each thing once. */
  count: number;
  /** Unread agent updates (agents' own notices, which Notifications leaves out for this person), less those about a Needs you item. */
  updates: number;
  /** The sidebar's AI number: Needs you plus unread agent updates, each fact once. */
  badge: number;
}

const NO_DRAFTS: AssistantDraft[] = [];
const NO_SUBJECTS: string[] = [];

/**
 * The AI home's one read model: who sees which part, and what agents wait on
 * the person for. Built on useNeedsYou (the one Needs you definition the
 * sidebar, My Tasks and notifications share; agents' blocked comments are
 * part of it) plus the person's assistant's reply drafts, so the sidebar's
 * AI badge, the bell, the tabs' counts and the lists are the same numbers.
 */
export function useAiHub(): AiHub {
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  const needsYou = useNeedsYou();
  const agentsOn = isModuleEnabled(access, 'agents');
  const person = !!access?.role && access.role !== 'agent';
  const assistant = useRead(agentsOn && person && teamMemberId ? myAssistantRead(isDemoMode) : null).data ?? null;
  const assistantsOn = !!assistant?.agents_on && !!assistant.enabled;
  const myAssistantId = assistantsOn ? assistant?.assistant?.id ?? null : null;
  const activity = useRead(myAssistantId ? myAssistantActivityRead(isDemoMode) : null).data;
  const drafts = activity?.drafts ?? NO_DRAFTS;
  // Agents' own notices live in the AI home (scope agents): their unread count is part of its badge.
  const updates = useRead(agentsOn && person ? unreadNotificationsRead(isDemoMode, 'agents') : null).data ?? 0;
  // A notice about a reply draft or suggestion still in Needs you is that item: counted once, as Needs you.
  const subjects = useRead(agentsOn && person ? unreadAgentSubjectsRead(isDemoMode) : null).data ?? NO_SUBJECTS;

  const homeAccess = useMemo(() => aiHomeAccess({
    role: access?.role,
    agentsOn,
    assistantsOn,
    manageAgents: hasPermission(access, 'agents.manage'),
    manageBudgets: hasPermission(access, 'agents.budgets'),
  }), [access, agentsOn, assistantsOn]);

  return useMemo(() => {
    const me = teamMemberId || null;
    // Used-up budgets (only for whoever manages them) sit in Company AI's list, or in Your assistant's for someone without it
    // (My Tasks lists and counts them too, so a manager who sees neither still finds them).
    const budgets = homeAccess.budgets ? budgetHubItems(needsYou.items) : [];
    const companyItems = homeAccess.companyAgents ? hubOrder([...companyHubItems(needsYou.agents), ...budgets]) : [];
    // Someone who sees Company AI's Needs you gets only what is asked of them by name here, so the lists never repeat each other.
    const addressedOnly = homeAccess.companyAgents;
    const mineOnly = homeAccess.assistant ? myHubItems({ needs: needsYou.agents, drafts, me, myAssistantId, addressedOnly }) : [];
    const mineItems = homeAccess.assistant && !homeAccess.companyAgents ? hubOrder([...mineOnly, ...budgets]) : mineOnly;
    const byKey = new Map([...companyItems, ...mineItems].map((item) => [item.key, item]));
    const unread = homeAccess.entry ? unreadAgentUpdates(updates, subjects, byKey) : 0;
    return {
      access: homeAccess,
      assistant,
      company: { needs: needsYou.agents, items: companyItems },
      mine: { needs: myNeeds(needsYou.agents, me, myAssistantId, { addressedOnly }), drafts, items: mineItems },
      all: hubOrder([...byKey.values()]),
      count: hubCount(companyItems, mineItems),
      updates: unread,
      badge: hubCount(companyItems, mineItems) + unread,
    };
  }, [homeAccess, teamMemberId, needsYou.agents, needsYou.items, drafts, myAssistantId, assistant, updates, subjects]);
}

/**
 * Where this person stands with AI (aiHomeState), for the AI screens: built
 * on the hub (the same assistant read the sidebar shares) plus the shared
 * reads each fact needs, loaded only for the people who may read them (an
 * Owner's connections, keys and service; the chart for people who manage
 * agents). Every screen reads the same cache entries, so nothing is fetched
 * twice. Not for the sidebar: it needs only useAiHub.
 */
export function useAiHomeState(hub: AiHub, enabled = true): AiHomeState {
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const role = access?.role ?? null;
  const owner = role === 'owner';
  const agentsOn = enabled && hub.access.entry;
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
  }), [role, agentsOn, hub.access.assistantContent, manageAgents, access, isDemoMode, hub.assistant, identities, connections, tree, hostKeys, service, pause]);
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
