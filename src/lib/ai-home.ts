import { isPersonRequest, type AgentNeedsYou } from '@/lib/agents-tab';
import type { AssistantDraft, AssistantReason, AssistantState } from '@/lib/assistant';
import type { Presence } from '@/lib/agents-ui';
import type { PillTone } from '@/components/ui/Pill';
import { formatElapsed } from '@/lib/time-format';
import type { Comment, Task, TeamMember } from '@/lib/types';
import { BLOCKED_COMMENT_PREFIX, type BlockedCommentSignal, type NeedsYouItem } from '@/lib/autonomy';

/**
 * The AI home (/ai): one place for everything AI.
 *
 *  - Your assistant (?tab=assistant): every person's own assistant, the AI
 *    tools they connect (Claude, ChatGPT) and their chat accounts, plus what
 *    agents are waiting on them for.
 *  - Company AI (?tab=company): the company agents as an org chart, what they
 *    need from people (Needs you), their runs, for people who
 *    manage agents; and company knowledge (?view=knowledge), what every
 *    person and agent here should know, which every member but a guest
 *    reads (the only view for those who do not manage agents).
 *  - Updates for every person, Analytics for people who manage agents.
 *  - Budgets (?tab=budgets): monthly AI budgets for roles, people and
 *    agents, and this month's standing, for whoever manages AI budgets.
 *  - Setup (?tab=setup): assistants on or off and who gets one, the agent
 *    service, chat apps and a pointer to keys. Owners.
 *
 * Old addresses (/assistant, /agent, /agent/<id>, /agent/new, Settings >
 * Assistants, the AI parts of Settings > Account) redirect here, deep links
 * kept. Pure and client-safe, so scripts/verify-ai-home.ts checks it alone.
 */

export const AI_HOME = '/ai';
export const HIRE_HREF = '/ai/agents/new';

export const AI_TABS = ['assistant', 'company', 'updates', 'analytics', 'budgets', 'setup'] as const;
export type AiTab = (typeof AI_TABS)[number];

export const COMPANY_VIEWS = ['agents', 'needs', 'runs', 'knowledge'] as const;
export type CompanyView = (typeof COMPANY_VIEWS)[number];
export const DEFAULT_COMPANY_VIEW: CompanyView = 'agents';

export const COMPANY_VIEW_LABELS: Record<CompanyView, string> = { agents: 'Agents', needs: 'Needs you', runs: 'Runs', knowledge: 'Knowledge' };

/** The query params each Company AI view owns (Runs keeps its filters in the URL). */
export const COMPANY_VIEW_PARAMS: Record<CompanyView, string[]> = {
  agents: [],
  needs: [],
  runs: ['agent', 'status', 'project', 'from', 'to', 'page'],
  knowledge: [],
};

/**
 * Company knowledge's home while the AI agents module is on. While it is off
 * the AI home is hidden, so it stays in Settings > Workspace (connected AI
 * tools still read it): see useSettingsAccess.
 */
export const COMPANY_KNOWLEDGE_HREF = aiHomeHref('company', { view: 'knowledge' });

/**
 * AI provider plans (Owners only), on Analytics beside the
 * subscription estimate they feed. Was Settings > Workspace > AI provider plans.
 */
export const PROVIDER_PLANS_HREF = aiHomeHref('analytics', {}, 'provider-plans');

/** A link into the AI home: a tab, its params, and an optional section anchor. */
export function aiHomeHref(tab?: AiTab, params: Record<string, string | null | undefined> = {}, hash?: string): string {
  const query = new URLSearchParams();
  if (tab) query.set('tab', tab);
  for (const [key, value] of Object.entries(params)) if (value) query.set(key, value);
  const search = query.toString();
  return `${AI_HOME}${search ? `?${search}` : ''}${hash ? `#${hash}` : ''}`;
}

/** An agent's own page, optionally on one of its tabs (access, rules, connect). */
export function agentPageHref(agentId: string, tab?: string): string {
  return `/ai/agents/${encodeURIComponent(agentId)}${tab ? `?tab=${encodeURIComponent(tab)}` : ''}`;
}

/**
 * Whether the viewer can open an agent's page (the /ai/agents gate,
 * agentProfileAccess): the AI agents module on, and agents.manage or being
 * one of its owners (isOwner, from its profile read; unknown counts as no).
 */
export function agentPageOpens(viewer: { agentsOn: boolean; manageAgents: boolean; isOwner: boolean | null | undefined }): boolean {
  return viewer.agentsOn && (viewer.manageAgents || viewer.isOwner === true);
}

/** What an agent's page says to someone who reached it but does not manage agents or own this one. */
export const AGENT_NO_MANAGE_TITLE = 'Only people who manage agents can change this agent.';

/**
 * Where a member's name links. A person: their Team profile. An agent: its
 * own page in AI for who manages agents; anyone else gets its read-only
 * Team profile, which sends its owners on once its read says they own it.
 */
export function memberPageHref(member: { id: string; role: string }, viewer: { agentsOn: boolean; manageAgents: boolean }): string {
  return member.role === 'agent' && agentPageOpens({ ...viewer, isOwner: null }) ? agentPageHref(member.id) : `/team/${member.id}`;
}

// ── Who sees what ───────────────────────────────────────────────────────

export interface AiHomeViewer {
  role: string | null | undefined;
  /** The AI agents module. */
  agentsOn: boolean;
  /** Assistants are on for the workspace (business settings). */
  assistantsOn: boolean;
  /** agents.manage */
  manageAgents: boolean;
  /** agents.budgets (left out: no). */
  manageBudgets?: boolean;
}

export interface AiHomeAccess {
  /** The sidebar entry and the page. */
  entry: boolean;
  /** Your assistant: your own AI (assistant, AI tools, chat accounts, what waits on you). */
  assistant: boolean;
  /** The assistant itself inside it: only while assistants are on. */
  assistantContent: boolean;
  /** Company AI: its knowledge, for every person but a guest. */
  company: boolean;
  /** Company AI's agents, Needs you, runs and analytics: people who manage agents. */
  companyAgents: boolean;
  updates: boolean;
  analytics: boolean;
  /** Budgets: monthly AI budgets and this month's standing, for whoever manages AI budgets. */
  budgets: boolean;
  setup: boolean;
}

/**
 * Who sees which part. Agents never sign in. With assistants off, nobody sees
 * an assistant (Owners turn them back on from Setup); the part still holds
 * the AI tools a person connects and what agents wait on them for. Company
 * AI's agents are for people who manage agents; its knowledge for every
 * person but a guest (as the server reads it). Budgets are for whoever
 * manages AI budgets (agents.budgets). Setup is for Owners. Nothing
 * shows while the AI agents module is off.
 */
export function aiHomeAccess(viewer: AiHomeViewer): AiHomeAccess {
  const person = !!viewer.role && viewer.role !== 'agent';
  if (!viewer.agentsOn || !person) return { entry: false, assistant: false, assistantContent: false, company: false, companyAgents: false, updates: false, analytics: false, budgets: false, setup: false };
  const assistant = true;
  const company = viewer.role !== 'guest';
  const companyAgents = company && viewer.manageAgents;
  const budgets = viewer.manageBudgets === true;
  const setup = viewer.role === 'owner';
  return { entry: assistant || company || setup, assistant, assistantContent: viewer.assistantsOn, company, companyAgents, updates: true, analytics: companyAgents, budgets, setup };
}

// ── Where this person stands with AI ────────────────────────────────────

/** What aiHomeState reads; each fact null while unknown (not loaded, or not this person's to read). */
export interface AiHomeStateInput extends AiHomeViewer {
  /** team.manage: whoever hires also manages the team. */
  manageTeam: boolean;
  /** agents.hire (Owners by default, grantable). Left out, an Owner holds it, as before. */
  hireAgents?: boolean;
  /** The demo workspace: nothing is hired for real. */
  isDemo?: boolean;
  /** The person's own assistant, from their assistant read. */
  assistant?: { state: AssistantState; reason: AssistantReason | null } | null;
  /** The chat bots the person can talk to their assistant through (their assistant read). */
  personalBots?: number | null;
  /** The person's own chat accounts (verified or not). */
  identities?: readonly { verified: boolean }[] | null;
  /** Every chat connection (an Owner's read). */
  chatConnections?: readonly { kind: 'personal' | 'company'; enabled: boolean }[] | null;
  /** The company agents in the chart (retired ones are left out here). */
  companyAgents?: readonly { retired_at?: string | null }[] | null;
  /** The working AI server keys (an Owner's). */
  hostKeys?: readonly { last_used_at: string | null; paused_at?: string | null }[] | null;
  /** The assistants' service connection (an Owner's). */
  assistantService?: { state: 'none' | 'waiting' | 'connected' } | null;
  /** Every agent paused at once (the kill switch). */
  pausedAt?: string | null;
}

/** How far a person's own assistant is set up: it exists, its AI server runs it, they can reach it from a chat app. */
export interface AssistantSetupProgress {
  steps: { key: 'made' | 'running' | 'chat'; done: boolean }[];
  done: number;
  total: number;
  /** The first step not done, or null when it is all set up. */
  next: 'running' | 'chat' | null;
}

export interface AiHomeState {
  role: 'owner' | 'admin' | 'member' | 'guest' | null;
  isGuest: boolean;
  agentsOn: boolean;
  assistantsOn: boolean;
  manageAgents: boolean;
  /** Hires company agents: an Owner who manages the team, outside the demo. */
  canHire: boolean;
  hasAssistant: boolean;
  assistantSetup: AssistantSetupProgress | null;
  /** Each kind of chat bot connected and on: null while unknown to this person. */
  chatAppsConnected: { company: boolean | null; personal: boolean | null };
  /** The person linked a chat account their assistant knows them by. */
  myChatLinked: boolean | null;
  companyAgentCount: number | null;
  /** Any AI server checked in: a working AI server key that has been used, or the assistants' connection. */
  agentServerConnected: boolean | null;
  /** Each AI server connection on its own: company agents (AI server keys) and assistants (the service key). */
  aiServer: { agents: boolean | null; assistants: boolean | null };
  agentsPaused: boolean;
  access: AiHomeAccess;
}

const KNOWN_ROLES = ['owner', 'admin', 'member', 'guest'] as const;

/**
 * Where this person stands with AI, worked out from the reads the AI screens
 * share (useAiHomeState): who they are, what is on, what they have set up and
 * what is missing. Screens read this instead of each deciding alone, so they
 * guide a person to the next step rather than hide what is not ready. A fact
 * this person cannot read stays null (unknown), never false.
 */
export function aiHomeState(input: AiHomeStateInput): AiHomeState {
  const access = aiHomeAccess(input);
  const role = (KNOWN_ROLES as readonly string[]).includes(input.role ?? '') ? input.role as AiHomeState['role'] : null;
  const isGuest = role === 'guest';
  const assistantsOn = input.agentsOn && input.assistantsOn;
  const assistant = assistantsOn ? input.assistant ?? null : null;
  const hasAssistant = !!assistant;
  const myChatLinked = input.identities == null ? null : input.identities.some((i) => i.verified);

  const connections = input.chatConnections;
  const enabledKind = (kind: 'personal' | 'company') => connections!.some((c) => c.kind === kind && c.enabled);
  const chatAppsConnected = connections
    ? { company: enabledKind('company'), personal: enabledKind('personal') }
    : { company: null, personal: input.personalBots == null ? null : input.personalBots > 0 };

  const hostLive = companyServerConnected(input.hostKeys ?? null);
  const serviceLive = input.assistantService == null ? null : input.assistantService.state === 'connected';
  const agentServerConnected = hostLive === true || serviceLive === true ? true : hostLive === null && serviceLive === null ? null : false;

  let assistantSetup: AssistantSetupProgress | null = null;
  if (assistant) {
    const running = assistant.state !== 'getting_ready' && !(assistant.state === 'broken' && (assistant.reason === 'no_key' || assistant.reason === 'offline'));
    const steps: AssistantSetupProgress['steps'] = [
      { key: 'made', done: true },
      { key: 'running', done: running },
      { key: 'chat', done: myChatLinked === true },
    ];
    const next = steps.find((s) => !s.done)?.key ?? null;
    assistantSetup = { steps, done: steps.filter((s) => s.done).length, total: steps.length, next: next === 'made' ? null : next };
  }

  return {
    role,
    isGuest,
    agentsOn: input.agentsOn,
    assistantsOn,
    manageAgents: input.manageAgents && !isGuest,
    canHire: input.agentsOn && (input.hireAgents ?? role === 'owner') && input.manageTeam && !input.isDemo,
    hasAssistant,
    assistantSetup,
    chatAppsConnected,
    myChatLinked,
    companyAgentCount: input.companyAgents == null ? null : input.companyAgents.filter((a) => !a.retired_at).length,
    agentServerConnected,
    aiServer: { agents: hostLive, assistants: serviceLive },
    agentsPaused: !!input.pausedAt,
    access,
  };
}

// ── Company AI's first run ──────────────────────────────────────────────

export type CompanySetupStepKey = 'server' | 'hire' | 'chat';

export interface CompanySetup {
  /**
   * checklist: an Owner with steps left; health: an Owner with all three
   * done (one line); ask: someone who cannot set it up, told who does;
   * loading: an Owner while a fact is still unknown (nothing flashes);
   * none: nothing to show (the module off, a guest, the demo, or a manager
   * who is not an Owner once agents are hired).
   */
  mode: 'checklist' | 'health' | 'ask' | 'loading' | 'none';
  /** The three steps, in order; done is null while unknown. */
  steps: { key: CompanySetupStepKey; done: boolean | null }[];
  done: number;
  total: number;
  /** The first step not done. */
  next: CompanySetupStepKey | null;
}

/**
 * Company AI's first run, from where the person stands (aiHomeState) plus
 * the AI server's own heartbeat (`serverLive`, the AI server read; null
 * while unknown). Three steps, each done from live state: an AI server
 * checked in (its heartbeat, or a used company agents key), a company agent
 * hired, a company chat app connected and on. Only an Owner reads all three
 * (the AI server and chat apps are theirs), so only an Owner gets the
 * checklist; once all are done it is one health line. Anyone else on
 * Company AI who cannot set it up reads who runs it instead: a member
 * always, a manager while there are no agents yet.
 */
export function companySetup(state: AiHomeState, facts: { serverLive: boolean | null; demo?: boolean }): CompanySetup {
  const server = facts.serverLive === true || state.aiServer.agents === true ? true : facts.serverLive === null && state.aiServer.agents === null ? null : false;
  const steps: CompanySetup['steps'] = [
    { key: 'server', done: server },
    { key: 'hire', done: state.companyAgentCount === null ? null : state.companyAgentCount > 0 },
    { key: 'chat', done: state.chatAppsConnected.company },
  ];
  const done = steps.filter((s) => s.done === true).length;
  const next = steps.find((s) => s.done !== true)?.key ?? null;
  const base = { steps, done, total: steps.length, next };
  if (!state.access.company || facts.demo) return { ...base, mode: 'none' };
  if (state.role === 'owner') {
    if (steps.some((s) => s.done === null)) return { ...base, mode: 'loading' };
    return { ...base, mode: done === steps.length ? 'health' : 'checklist' };
  }
  if (!state.access.companyAgents) return { ...base, mode: 'ask' };
  return { ...base, mode: state.companyAgentCount === 0 ? 'ask' : 'none' };
}

/** Names in words: "Ciara", "Ciara and Sam", "Ciara, Sam and Lee", "Ciara, Sam and 3 others". */
export function namesInWords(names: readonly string[], shown = 3): string {
  const list = names.filter(Boolean);
  if (list.length <= 1) return list[0] ?? '';
  if (list.length <= shown) return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
  const rest = list.length - (shown - 1);
  return `${list.slice(0, shown - 1).join(', ')} and ${rest} others`;
}

/**
 * Who runs company AI, for someone who cannot set it up or manage its
 * agents (the workspace's Owners, by name): plain, and says who to ask.
 */
export function companyRunByLine(ownerNames: readonly string[], viewer: { manageAgents: boolean }): string {
  const who = ownerNames.length ? namesInWords(ownerNames) : 'your workspace Owners';
  const them = ownerNames.length === 1 ? ownerNames[0] : 'them';
  return viewer.manageAgents
    ? `${who} ${ownerNames.length === 1 ? 'sets' : 'set'} up company AI here: the AI server, hiring agents and chat apps. Ask ${them} to hire your first agent.`
    : `${who} ${ownerNames.length === 1 ? 'runs' : 'run'} the company's agents. To get help from one, or to change what one does, ask ${them}.`;
}

// Only the heartbeat confirms a connection. An active account can still be idle or paused.
export function companyHealthParts(input: { serverLive: boolean | null; agentsPaused: boolean; chatApps: readonly string[] }): string[] {
  const parts = [input.serverLive === null ? 'Server status unknown' : input.serverLive ? 'AI server connected' : 'AI server not connected'];
  if (input.agentsPaused) parts.push('Every agent paused');
  parts.push(input.chatApps.length ? `${namesInWords([...new Set(input.chatApps)])} connected` : 'No chat app');
  return parts;
}

/**
 * "How to use me" for a company agent (HowToUseMe), from what the app knows
 * about it: its own description (or its job title), the projects it works
 * on and its rules. Plain words, no ids; examples name its projects so they
 * are worth asking.
 */
export function companyAgentHowTo(agent: {
  title?: string | null;
  description?: string | null;
  projects?: readonly string[];
  rules?: { agent_self_assign?: boolean; agent_close_policy?: string; agent_create_policy?: string } | null;
}): { does: string[]; doesNot: string[]; examples: string[] } {
  const does: string[] = [];
  const sentences = (agent.description ?? '').split(/(?<=[.!?])\s+/).map((s) => s.trim().replace(/[.!?]$/, '')).filter(Boolean);
  if (sentences.length) does.push(...sentences.slice(0, 2));
  else if (agent.title?.trim()) does.push(`Works as your ${agent.title.trim().charAt(0).toLowerCase()}${agent.title.trim().slice(1)}`);
  const projects = (agent.projects ?? []).filter(Boolean);
  if (projects.length) does.push(`Works on ${namesInWords(projects)}`);
  if (agent.rules?.agent_self_assign) does.push('Picks up work nobody has taken on its projects');
  if (!does.length) does.push('Takes on work you hand it and reports back');

  const doesNot: string[] = [];
  if (agent.rules?.agent_close_policy === 'review') doesNot.push('Close a task before a person has checked it');
  if (agent.rules?.agent_create_policy === 'approval') doesNot.push('Add tasks without a person approving them');
  doesNot.push('Change its own rules or what it may do');

  const examples = [
    'What are you working on right now?',
    projects.length ? `What is left to do on ${projects[0]}?` : 'What could you take off my plate this week?',
    'Is anything waiting on me?',
  ];
  return { does, doesNot, examples };
}

/** The name of the first part: the workspace's word for an assistant while they are on, "Your AI" while they are off. */
export function assistantTabLabel(assistantsOn: boolean, label: string | null | undefined): string {
  if (!assistantsOn) return 'Your AI';
  const word = (label ?? '').trim() || 'Assistant';
  return `Your ${word.charAt(0).toLowerCase()}${word.slice(1)}`;
}

/**
 * The sidebar's AI entry and the AI home's title: "AI Agents" for staff who
 * see the AI home. A guest (a client) never sees agents or the company's AI:
 * only their own assistant, when an Owner gave them one, under its own name
 * ("Your assistant"); with none, no entry at all. Null: no entry.
 */
export function aiNavEntry(viewer: AiHomeViewer, mine: { hasAssistant: boolean; assistantLabel: string | null | undefined }): { label: string } | null {
  const access = aiHomeAccess(viewer);
  if (!access.entry) return null;
  if (viewer.role !== 'guest') return { label: 'AI Agents' };
  return access.assistantContent && mine.hasAssistant ? { label: assistantTabLabel(true, mine.assistantLabel) } : null;
}

/** The tab a ?tab= opens: the one asked for when this person sees it, else the first they do (null: none). */
export function aiTabFrom(value: string | null | undefined, access: AiHomeAccess, view?: string | null, anchor?: string): AiTab | null {
  // Preserve links from the old combined pages, subject to the same access as the new tabs.
  if (anchor === 'agent-updates' && access.updates) return 'updates';
  if (anchor === 'needs-you-company' && access.companyAgents) return 'company';
  if (value === 'company' && view === 'analytics' && access.analytics) return 'analytics';
  const visible = AI_TABS.filter((tab) => access[tab]);
  if (value && (visible as readonly string[]).includes(value)) return value as AiTab;
  return visible[0] ?? null;
}

export const ASSISTANT_VIEWS = ['overview', 'profile', 'activity', 'memory', 'connections', 'settings'] as const;
export type AssistantView = (typeof ASSISTANT_VIEWS)[number];
export const ASSISTANT_VIEW_LABELS: Record<AssistantView, string> = {
  overview: 'Home', profile: 'Profile', activity: 'Activity', memory: 'Memory', connections: 'Connections', settings: 'Settings',
};

/** Existing Inbox, Settings and guide links name the destination control by its anchor. */
export function assistantViewFrom(view: string | null, anchor = ''): AssistantView {
  if (['connect-ai', 'chat-accounts', 'linked-accounts', 'my-keys'].includes(anchor)) return 'connections';
  if (anchor === 'assistant-memory') return 'memory';
  if (anchor === 'assistant-profile') return 'profile';
  if (['sort-inbox', 'draft-replies'].includes(anchor)) return 'settings';
  if (anchor === 'needs-you-mine') return 'overview';
  return ASSISTANT_VIEWS.find((key) => key === view) ?? 'overview';
}

/** Managers get the roster, their decision queue, runs and knowledge. Other members get knowledge. */
export function companyViewsFor(access: Pick<AiHomeAccess, 'companyAgents'>): readonly CompanyView[] {
  return access.companyAgents ? COMPANY_VIEWS : ['knowledge'];
}

/** The view a ?view= opens: the one asked for when this person sees it, else their first (Agents for managers). */
export function companyViewFrom(value: string | null | undefined, access: Pick<AiHomeAccess, 'companyAgents'> = { companyAgents: true }, anchor = ''): CompanyView {
  if (anchor === 'needs-you-company' && access.companyAgents) return 'needs';
  const views = companyViewsFor(access);
  return (views as readonly string[]).includes(value ?? '') ? value as CompanyView : views[0];
}

// ── Old addresses ───────────────────────────────────────────────────────

/** A server page's searchParams, as Next hands them over. */
export type PageSearchParams = Record<string, string | string[] | undefined>;

/** A server page's searchParams as URLSearchParams (a repeated key keeps every value). */
export function searchParamsOf(params: PageSearchParams): URLSearchParams {
  const out = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) for (const v of value) out.append(key, v);
    else if (value !== undefined) out.set(key, value);
  }
  return out;
}

const copy = (params: URLSearchParams, keys: string[]): Record<string, string | null> =>
  Object.fromEntries(keys.map((key) => [key, params.get(key)]));

/**
 * /agent?… (the old Agents page) to its home. The roster opens first.
 * Needs you has its own view, Runs keeps its filters, Analytics (and its old
 * name, usage) its own view; an old ?agent=<id> on the roster opens that
 * agent's page. The open task (?task=) comes along.
 */
export function legacyAgentsRedirect(params: URLSearchParams): string {
  const tab = params.get('tab');
  const task = params.get('task');
  if ((tab === 'agents' || !tab) && params.get('agent') && !params.get('status')) return agentPageHref(params.get('agent')!);
  if (tab === 'runs') return aiHomeHref('company', { view: 'runs', ...copy(params, COMPANY_VIEW_PARAMS.runs), task });
  if (tab === 'needs') return aiHomeHref('company', { view: 'needs', task });
  if (tab === 'analytics' || tab === 'usage') return aiHomeHref('analytics', { task });
  return aiHomeHref('company', { task });
}

/** /agent/<id>?tab=… to the agent's page, its tab and any other params kept. */
export function legacyAgentProfileRedirect(agentId: string, params: URLSearchParams): string {
  const search = params.toString();
  return `/ai/agents/${encodeURIComponent(agentId)}${search ? `?${search}` : ''}`;
}

/**
 * Hire makes company agents only. A link into the old personal path
 * (?kind=personal) goes to Your assistant instead (null: stay on Hire).
 */
export function personalHireRedirect(params: URLSearchParams): string | null {
  return params.get('kind') === 'personal' ? aiHomeHref('assistant') : null;
}

/** /agent/new?… (hiring) to its new address, ?project= and ?mode= kept; the old personal path to Your assistant. */
export function legacyHireRedirect(params: URLSearchParams): string {
  const personal = personalHireRedirect(params);
  if (personal) return personal;
  const search = params.toString();
  return `${HIRE_HREF}${search ? `?${search}` : ''}`;
}

/** /assistant to Your assistant. */
export function legacyAssistantRedirect(params: URLSearchParams): string {
  return aiHomeHref('assistant', copy(params, ['task']));
}

/** Settings > Assistants to Setup. */
export function legacyAssistantSettingsRedirect(): string {
  return aiHomeHref('setup');
}

/**
 * Old Settings anchors (/settings#<id>, /settings/account#<id>) that moved to
 * the AI home: each to its part, the anchor kept so the page scrolls to it.
 */
export const AI_SECTION_HREFS: Readonly<Record<string, string>> = {
  'assistant-service': aiHomeHref('setup', {}, 'assistant-service'),
  assistants: aiHomeHref('setup', {}, 'assistants'),
  'assistant-setups': aiHomeHref('setup', {}, 'assistant-setups'),
  'assistant-status': aiHomeHref('setup', {}, 'assistant-status'),
  'chat-connections': aiHomeHref('setup', {}, 'chat-connections'),
  'connect-ai': aiHomeHref('assistant', {}, 'connect-ai'),
  'chat-accounts': aiHomeHref('assistant', {}, 'chat-accounts'),
  'linked-accounts': aiHomeHref('assistant', {}, 'chat-accounts'),
  // Your own API keys, beside Connect AI (also under Mine in Settings > Developers).
  'my-keys': aiHomeHref('assistant', {}, 'my-keys'),
};

// ── Needs you: what agents are waiting on a person for ──────────────────

/**
 * Agents' blocked comments that wait on a person, worked out from the tasks
 * a browser holds: the mirror of pm.my_blocked_comments for the demo and the
 * tests (the app reads the database's answer). A comment is blocked when an
 * agent wrote it with blocked: true or starting "[BLOCKED]"; it waits until a
 * person comments after it or the agent writes again, and only while the
 * task is open and still in the status it had then. Who it waits on (the
 * agent's managers, the task's people) is the database's to say; this lists
 * every one in reach.
 */
export function blockedCommentSignals(tasks: Task[], team: Pick<TeamMember, 'id' | 'role' | 'name'>[]): BlockedCommentSignal[] {
  const agents = new Map(team.filter((m) => m.role === 'agent').map((m) => [m.id, m.name]));
  const out: BlockedCommentSignal[] = [];
  for (const task of tasks) {
    if (task.status === 'done') continue;
    const comments = [...(task.comments ?? [])].sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : 1));
    comments.forEach((comment, index) => {
      if (!agents.has(comment.user_id)) return;
      if (!(comment.blocked || BLOCKED_COMMENT_PREFIX.test(comment.text))) return;
      const status = (comment as Comment & { blocked_task_status?: string | null }).blocked_task_status;
      if (status && status !== task.status) return;
      const over = comments.slice(index + 1).some((later) => !agents.has(later.user_id) || later.user_id === comment.user_id);
      if (over) return;
      out.push({
        comment_id: comment.id, task_id: task.id, task_title: task.title, project_id: task.project_id,
        agent_id: comment.user_id, agent_name: agents.get(comment.user_id) ?? null, text: comment.text, created_at: comment.created_at,
      });
    });
  }
  return out.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
}

export type HubKind = 'ai_server' | 'question' | 'approval' | 'blocked' | 'merge' | 'review' | 'suggestion' | 'draft' | 'budget';

/** One thing waiting on the person, keyed so the same thing is counted once wherever it shows. */
export interface HubItem {
  key: string;
  kind: HubKind;
  /** When it started waiting. */
  at: string;
  agentId: string | null;
  taskId: string | null;
}

/** The AI server down first (nothing works until it is back), then stuck work (it holds everything behind it), then decisions, then work to check, then ideas; longest waiting first in each. */
const KIND_RANK: Record<HubKind, number> = {
  ai_server: -1, blocked: 0, budget: 1, approval: 1, question: 1, merge: 2, review: 2, draft: 2, suggestion: 3,
};

export function hubOrder<T extends HubItem>(items: T[]): T[] {
  return [...items].sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || (a.at < b.at ? -1 : a.at > b.at ? 1 : 0) || (a.key < b.key ? -1 : 1));
}

/** The one Needs you row for the AI server being down (its key, counted once wherever it shows). */
export const AI_SERVER_HUB_KEY = 'a:server';

/**
 * Company AI's Needs you: everything agents wait on people for that this
 * manager sees (the Agents page's Needs you, same count): stuck work
 * however the agent said so (an event, a blocked run, a blocked comment).
 */
export function companyHubItems(needs: AgentNeedsYou, options: { personRequests?: boolean } = {}): HubItem[] {
  // A person's request (a member asking for an assistant) is the Owner's own to answer, in Your AI.
  const questions = options.personRequests ? needs.questions : needs.questions.filter((q) => !isPersonRequest(q));
  return hubOrder([
    ...questions.map((q): HubItem => ({ key: `q:${q.id}`, kind: q.kind === 'approval' ? 'approval' : 'question', at: q.created_at, agentId: q.asked_by, taskId: q.task_id })),
    ...needs.blocked.map((b): HubItem => ({ key: `b:${b.task.id}`, kind: 'blocked', at: b.since ?? b.task.updated_at, agentId: b.agentId, taskId: b.task.id })),
    ...needs.inReview.map((r): HubItem => ({ key: `r:${r.task.id}`, kind: r.reviewerVerdict !== undefined ? 'merge' : 'review', at: r.task.updated_at, agentId: r.agentId || null, taskId: r.task.id })),
    ...needs.pendingSuggestions.map((s): HubItem => ({ key: `s:${s.id}`, kind: 'suggestion', at: s.created_at, agentId: s.proposed_by, taskId: null })),
    ...(needs.aiServer ? [{ key: AI_SERVER_HUB_KEY, kind: 'ai_server' as const, at: needs.aiServer.since, agentId: null, taskId: null }] : []),
  ]);
}

/**
 * Budgets used up this month, from Needs you (computeNeedsYou, snoozes left
 * out), as hub rows keyed by their subject (g:<id>): a decision to make, so
 * ranked with questions. Only someone who manages AI budgets has any.
 */
export function budgetHubItems(items: readonly Pick<NeedsYouItem, 'kind' | 'budget' | 'since'>[]): HubItem[] {
  return items.flatMap((item): HubItem[] => (item.kind === 'budget' && item.budget ? [{
    key: `g:${item.budget.subject.id}`, kind: 'budget', at: item.since ?? item.budget.period_start,
    agentId: item.budget.subject.kind === 'agent' ? item.budget.subject.id : null, taskId: null,
  }] : []));
}

/** Whether a task is this person's: assigned to them. */
const isTheirs = (task: Pick<Task, 'assignee_ids'>, me: string) => (task.assignee_ids ?? []).includes(me);

/**
 * The person's own slice of what agents wait on: questions and approvals
 * asked to them, stuck work on their tasks or from their own assistant, and
 * reply drafts their assistant wrote. Reviews and suggestions are for the
 * people who manage agents (Company AI).
 *
 * `addressedOnly` (someone who also sees Company AI's Needs you): only the
 * questions and approvals asked to them by name; one asked to a group, or
 * that they may answer as a manager, stays in Company AI's list, so the two
 * lists never repeat each other. Everyone else keeps every question they
 * may answer, since Your assistant is the only place they see them.
 */
export function myNeeds(needs: AgentNeedsYou, me: string | null, myAssistantId: string | null, options: { addressedOnly?: boolean } = {}): AgentNeedsYou {
  if (!me) return { questions: [], blocked: [], inReview: [], suggestions: 0, pendingSuggestions: [], total: 0 };
  const questions = options.addressedOnly ? needs.questions.filter((q) => q.asked_to === me) : needs.questions;
  const blocked = needs.blocked.filter((b) => isTheirs(b.task, me) || (myAssistantId !== null && b.agentId === myAssistantId));
  return { questions, blocked, inReview: [], suggestions: 0, pendingSuggestions: [], total: questions.length + blocked.length };
}

export function myHubItems(input: {
  needs: AgentNeedsYou;
  drafts: AssistantDraft[];
  me: string | null;
  myAssistantId: string | null;
  /** Only what is asked of this person by name (myNeeds): for someone who also sees Company AI's Needs you. */
  addressedOnly?: boolean;
}): HubItem[] {
  if (!input.me) return [];
  const mine = myNeeds(input.needs, input.me, input.myAssistantId, { addressedOnly: input.addressedOnly });
  return hubOrder([
    ...companyHubItems(mine, { personRequests: true }),
    ...input.drafts.map((d): HubItem => ({ key: `d:${d.id}`, kind: 'draft', at: d.completed_at ?? '', agentId: input.myAssistantId, taskId: null })),
  ]);
}

/**
 * Needs you in one line for the company decision queue. What kinds
 * wait, most pressing first ("2 stuck, 1 decision, 3 to check"); null when
 * nothing waits.
 */
export function needsSummary(items: readonly Pick<HubItem, 'kind'>[]): string | null {
  if (items.length === 0) return null;
  const count = (kinds: HubKind[]) => items.filter((i) => kinds.includes(i.kind)).length;
  const parts: string[] = [];
  const stuck = count(['blocked']);
  const decisions = count(['question', 'approval']);
  const check = count(['merge', 'review', 'draft']);
  const ideas = count(['suggestion']);
  if (count(['ai_server'])) parts.push('AI server not responding');
  const budgets = count(['budget']);
  if (stuck) parts.push(`${stuck} stuck`);
  if (budgets) parts.push(`${budgets} ${budgets === 1 ? 'budget' : 'budgets'} used up`);
  if (decisions) parts.push(`${decisions} ${decisions === 1 ? 'decision' : 'decisions'}`);
  if (check) parts.push(`${check} to check`);
  if (ideas) parts.push(`${ideas} ${ideas === 1 ? 'suggestion' : 'suggestions'}`);
  return parts.join(', ');
}

/** How long something has waited on a person, in words: "Waiting on you 3 h", "Waiting on you 16 min". */
export function waitedWords(since: string, now: number = Date.now()): string {
  const at = Date.parse(since);
  if (!Number.isFinite(at)) return 'Waiting on you';
  const waited = Math.max(0, now - at);
  return waited < 60_000 ? 'Waiting on you now' : `Waiting on you ${formatElapsed(waited)}`;
}

/** The sidebar's AI count: everything in either list, each thing once. */
export function hubCount(company: HubItem[], mine: HubItem[]): number {
  return new Set([...company, ...mine].map((item) => item.key)).size;
}

/** The count in words, for the sidebar badge and the tabs. */
export function hubCountLabel(count: number): string {
  return `${count} ${count === 1 ? 'thing needs' : 'things need'} you from AI: questions, approvals, stuck work and reviews`;
}

/**
 * Unread agent updates that are not already in Needs you: a notice about a
 * reply draft or suggestion still waiting there (its hub key among the
 * person's Needs you keys) is that item, counted once as Needs you.
 */
export function unreadAgentUpdates(unread: number, unreadSubjects: readonly string[], needsYou: { has(key: string): boolean }): number {
  return Math.max(0, unread - unreadSubjects.filter((key) => needsYou.has(key)).length);
}

/**
 * The AI entry's and tab's number in words: what needs you plus unread agent
 * updates, each fact once ("3 need you, 2 unread agent updates"). The bell
 * never counts either.
 */
export function aiBadgeLabel(needs: number, updates: number): string {
  if (updates === 0) return hubCountLabel(needs);
  const unread = `${updates} unread agent ${updates === 1 ? 'update' : 'updates'}`;
  return needs === 0 ? unread : `${needs} ${needs === 1 ? 'needs' : 'need'} you, ${unread}`;
}

// ── The org chart ───────────────────────────────────────────────────────

/** What a quiet company agent reads while it shows no sign of running and no AI server runs company agents. */
export const NO_AI_SERVER_LABEL = 'Not running: no AI server';

/**
 * Whether an agent has shown it runs somewhere of its own: telemetry or a
 * health report ever seen, its own key used, or it is an external agent.
 * Such an agent never reads "Not running: no AI server" (a fleet that runs
 * each agent on its own key needs no AI server).
 */
export function runsOnItsOwn(signs: { lastSeenAt?: number | null; hasHealth?: boolean; ownKeyUsed?: boolean; external?: boolean }): boolean {
  return !!signs.lastSeenAt || !!signs.hasHealth || !!signs.ownKeyUsed || !!signs.external;
}

/**
 * How a node says what the agent is doing: "3 working now" when several runs
 * are going. While every agent is paused each reads Paused, as the banner
 * says. With no AI server for company agents, an idle agent that has never
 * shown it runs on its own (runsOnItsOwn) reads "Not running: no AI server"
 * rather than Idle. Offline is never replaced: it stays a problem.
 */
export function orgPresence(presence: Presence, runningCount: number, context: { agentsPaused?: boolean; agentServerConnected?: boolean | null; runsOnItsOwn?: boolean } = {}): { label: string; tone: PillTone } {
  if (presence === 'suspended') return { label: 'Suspended', tone: 'neutral' };
  if (presence === 'paused' || context.agentsPaused) return { label: 'Paused', tone: 'neutral' };
  if (runningCount > 1) return { label: `${runningCount} working now`, tone: 'good' };
  if (runningCount === 1 || presence === 'working' || presence === 'reviewing') return { label: 'Working', tone: 'good' };
  if (presence === 'blocked') return { label: 'Waiting on a person', tone: 'waiting' };
  if (presence === 'offline') return { label: 'Offline', tone: 'problem' };
  if (presence === 'idle' && context.agentServerConnected === false && context.runsOnItsOwn === false) return { label: NO_AI_SERVER_LABEL, tone: 'waiting' };
  return { label: 'Idle', tone: 'neutral' };
}

/**
 * The working AI server keys for company agents as far as this person knows
 * them: null while unknown (not an Owner, the demo, the keys still loading
 * or failed to load), so nothing reads "not connected" before it is known.
 */
export function knownHostKeys<K extends { last_used_at: string | null; paused_at?: string | null }>(working: () => K[], state: { owner: boolean; demo: boolean; loading: boolean; failed: boolean }): K[] | null {
  if (!state.owner || state.demo || state.loading || state.failed) return null;
  return working();
}

/** Whether any AI server runs company agents: a working key that has been used and is not paused; null while unknown. */
export function companyServerConnected(keys: readonly { last_used_at: string | null; paused_at?: string | null }[] | null): boolean | null {
  return keys === null ? null : keys.some((k) => !!k.last_used_at && !k.paused_at);
}

export interface OrgNode {
  id: string;
  orchestrator_id: string | null;
  depth: number;
  report_ids: string[];
}

/**
 * The chart's rows in reading order, each orchestrator followed by its team
 * (the tree read already orders it so). `topShown` caps the top-level
 * branches shown (a hundred agents page through "Show more"); a branch shows
 * whole. A search keeps every match and the orchestrators above it.
 */
export function orgChartRows<T extends OrgNode>(nodes: T[], options: { topShown?: number; match?: (node: T) => boolean } = {}): { rows: T[]; tops: number } {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  let keep: Set<string> | null = null;
  if (options.match) {
    keep = new Set();
    for (const node of nodes) {
      if (!options.match(node)) continue;
      let at: T | undefined = node;
      let guard = 0;
      while (at && !keep.has(at.id) && guard++ < 10) {
        keep.add(at.id);
        at = at.orchestrator_id ? byId.get(at.orchestrator_id) : undefined;
      }
    }
  }
  const visible = keep ? nodes.filter((n) => keep!.has(n.id)) : nodes;
  const tops = visible.filter((n) => n.depth === 0).length;
  if (options.topShown === undefined) return { rows: visible, tops };
  const rows: T[] = [];
  let seenTops = 0;
  for (const node of visible) {
    if (node.depth === 0) seenTops++;
    if (seenTops > options.topShown) break;
    rows.push(node);
  }
  return { rows, tops };
}

/**
 * The chart without suspended agents, and the suspended ones for one
 * collapsed row at its end (QA with 63 agents, most of them old suspended
 * test agents). A suspended orchestrator that still heads an active or
 * paused agent stays in the chart, so that team reads under it. Order kept.
 */
export function orgChartSplit<T extends OrgNode & { status?: string | null }>(nodes: T[]): { chart: T[]; suspended: T[] } {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const keep = new Set<string>();
  for (const node of nodes) {
    if (node.status === 'suspended') continue;
    let at: T | undefined = node;
    let guard = 0;
    while (at && !keep.has(at.id) && guard++ < 10) {
      keep.add(at.id);
      at = at.orchestrator_id ? byId.get(at.orchestrator_id) : undefined;
    }
  }
  return { chart: nodes.filter((n) => keep.has(n.id)), suspended: nodes.filter((n) => !keep.has(n.id)) };
}
