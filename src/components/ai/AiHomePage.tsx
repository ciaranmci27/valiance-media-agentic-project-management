'use client';

import { Activity, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Card, CardRow } from '@/components/ui/Card';
import { Clock } from 'lucide-react';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useTaskUrlParam } from '@/lib/use-task-url';
import { companyHireAllowed } from '@/components/agent/hire/hire-access';
import { useRead, warmReads } from '@/lib/query-cache';
import { availableAssistantView } from './assistant/assistant-view';
import { warmAiEntry } from '@/lib/ai-entry';
import { useCompanyServerConnected, useAiHub } from '@/lib/use-ai-hub';
import { profileTimeZone } from '@/lib/time-zone';
import {
  HIRE_HREF, RUN_PARAMS, activityViewFrom, activityViewsFor, aiHomeHref, aiTabFrom, aiTabsFor, assistantTabLabel,
  assistantViewFrom, companyRunByLine, legacyNeedsHref, type AiTab, type ActivityView, type AssistantView,
} from '@/lib/ai-home';
import { NO_RUN_FILTERS, RUNS_PAGE_SIZE, runFilterParams, runFiltersFrom, type RunFeedFilters } from '@/lib/agents-tab';
import { Bone } from '@/components/ui/Skeleton';
import { Header, HeaderBack, HeaderCreate } from '@/components/layout/Header';
import { ICONS } from '@/lib/icons';
import { Button } from '@/components/ui/Button';
import { Tabs, tabPanelId, tabId, type TabItem } from '@/components/ui/Tabs';
import { AgentsPauseBanner } from '@/components/agent/AgentsPauseBanner';
import { RunFeed } from '@/components/agent/runs/RunFeed';
import { AgentAnalytics } from '@/components/agent/analytics/AgentAnalytics';
import { analyticsScope } from '@/lib/agent-analytics-prefs';
import { warmAnalytics } from '@/components/agent/analytics/warm-analytics';
import { AgentOrgChart } from './AgentOrgChart';
import { AgentUpdatesCard } from './AgentUpdatesCard';
import { CompanyKnowledge } from './CompanyKnowledge';
import { SetupTab } from './SetupTab';
import { BudgetsTab } from './budgets/BudgetsTab';
import { AssistantCard, YourAssistantTab } from './YourAssistantTab';
import {
  agentRunFeedRead, agentsPauseDemoRead, agentsPauseRead, agentTemplatesRead, agentTreeRead,
  myAssistantRead, useAssistantAccessRefresh, useIntent,
} from '@/lib/reads';
import { DecidedList } from '@/components/agent/NeedsYouView';
import { SuggestionsTab } from './SuggestionsTab';
import { WhoYouCanAsk } from './company/WhoYouCanAsk';
import { aiGuideFor } from './ai-guide-links';
import { useGuideWorkspace } from '@/components/guides/use-guide-workspace';

const LABELS: Record<AiTab, string> = {
  agents: 'Agents', suggestions: 'Suggestions', activity: 'Activity', knowledge: 'Knowledge',
  analytics: 'Analytics', budgets: 'Budgets', setup: 'Setup', assistant: 'Your assistant',
};

const SUBTITLES: Record<Exclude<AiTab, 'assistant'>, string> = {
  agents: 'See what each agent does and who they work with.',
  suggestions: 'Choose which suggestions from your agents to turn into tasks.',
  activity: 'Review agent updates, decisions and runs in one place.',
  knowledge: 'Keep shared instructions and company information in one place.',
  analytics: 'Compare how agents spend their time and what their work costs.',
  budgets: 'Track AI spending against monthly limits for people and agents.',
  setup: 'Connect your AI server and set up assistants for your team.',
};

const ASSISTANT_SUBTITLES: Record<AssistantView, string> = {
  overview: 'See what your assistant can help you with today.',
  profile: 'Choose how your assistant communicates and works with you.',
  activity: 'Review the work your assistant has done for you.',
  memory: 'Review what your assistant remembers about your preferences.',
  connections: 'Link a chat account or connect an AI tool to your work.',
  history: 'Review changes and actions recorded for this agent.',
  'agent-runs': 'Review each run and see how it ended.',
  rules: 'Set limits and decide when this agent asks for help.',
  billing: 'Review how this agent’s work is billed.',
  projects: 'See which projects this agent works on and how.',
  access: 'Manage agent permissions, keys and server settings.',
  settings: 'Choose what your assistant can access and do for you.',
};

function watchAnchor(notify: () => void) {
  window.addEventListener('hashchange', notify);
  window.addEventListener('popstate', notify);
  return () => {
    window.removeEventListener('hashchange', notify);
    window.removeEventListener('popstate', notify);
  };
}

const readAnchor = () => window.location.hash.slice(1);

/** Each section has a link. Keep a visited panel mounted for edits, only while access lasts. */
export function AiHomePage() {
  const { team, projects } = useApp();
  const { access, teamMemberId, user } = useAuth();
  const { isDemoMode } = useDemo();
  const prefsScope = useMemo(() => analyticsScope(user?.id, access, isDemoMode, projects, team),
    [user?.id, access, isDemoMode, projects, team]);
  const hub = useAiHub();
  const intent = useIntent();
  const guideWorkspace = useGuideWorkspace();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { openTask } = useTaskUrlParam();
  const [visited, setVisited] = useState<Set<string>>(() => new Set());
  const anchor = useSyncExternalStore(watchAnchor, readAnchor, () => '');
  const tab = searchParams.get('tab');
  const requestedView = searchParams.get('view');
  const redirect = legacyNeedsHref(tab, requestedView, anchor, searchParams.get('task'));
  useEffect(() => {
    if (redirect) router.replace(redirect);
  }, [redirect, router]);
  const active = aiTabFrom(tab, hub.access, requestedView, anchor);
  const assistantPending = useRead(active === 'assistant' ? myAssistantRead(isDemoMode) : null).loading;
  const billing = isModuleEnabled(access, 'billing') && hasPermission(access, 'billing.manage');
  const section = availableAssistantView(assistantViewFrom(requestedView, anchor), hub, access?.role === 'guest', { pending: assistantPending, billing, demo: isDemoMode });
  const activityViews = activityViewsFor(hub.access);
  const view = activityViewFrom(anchor === 'agent-updates' || tab === 'updates' ? null : requestedView, hub.access);
  const manageCompany = hub.access.companyAgents;
  const serverConnected = useCompanyServerConnected();
  const pause = useRead(manageCompany && active === 'agents' ? (isDemoMode ? agentsPauseDemoRead : agentsPauseRead) : null);
  const guest = access?.role === 'guest';
  const guestWithout = guest && !hub.assistant?.assistant;
  const personal = active === 'assistant';
  useAssistantAccessRefresh((personal || active === 'agents') && !!hub.assistant?.assistant);
  const assistantLabel = assistantTabLabel(hub.access.assistantContent && !guestWithout, hub.assistant?.label);
  const pageTitle = assistantPending ? (
    <span className="relative block">
      <span className="sr-only">Loading your assistant</span>
      <span aria-hidden="true" className="invisible">AI</span>
      <span className="absolute inset-0 flex items-center"><Bone className="h-6 w-28 max-w-full" /></span>
    </span>
  ) : personal ? hub.assistant?.assistant?.name || assistantLabel : guest ? assistantLabel : 'AI Agents';
  const isOwner = access?.role === 'owner';
  // Who runs company AI, by name, for someone who cannot set it up.
  const ownerNames = useMemo(() => team.filter((m) => m.role === 'owner' && m.status !== 'suspended').map((m) => m.name), [team]);
  const runBy = companyRunByLine(ownerNames, { manageAgents: manageCompany });

  const pushParams = useCallback((next: URLSearchParams) => {
    const query = next.toString();
    const oldURL = window.location.href;
    const hadAnchor = !!window.location.hash;
    window.history.pushState(null, '', query ? `${pathname}?${query}` : pathname);
    // Home can remove only the fragment. pushState fires no hashchange and the query stays the same.
    if (hadAnchor) window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: window.location.href }));
  }, [pathname]);

  // Runs owns its filters. Preserve an open task across switches, but never leak filters into another view.
  const runsOpen = active === 'activity' && manageCompany;
  const lastRuns = useRef<Record<string, string>>({});
  const setPlace = useCallback((tab: AiTab, nextView?: ActivityView | AssistantView, params?: Record<string, string | null>) => {
    const next = new URLSearchParams(searchParams.toString());
    if (runsOpen) {
      lastRuns.current = Object.fromEntries([...next].filter(([key]) => RUN_PARAMS.includes(key)));
    }
    for (const key of ['view', 'action', ...RUN_PARAMS]) next.delete(key);
    next.set('tab', tab);
    if (nextView && nextView !== 'overview' && nextView !== 'updates') next.set('view', nextView);
    if (tab === 'activity' && manageCompany) {
      for (const [key, value] of Object.entries(params ?? lastRuns.current)) if (value) next.set(key, value);
    }
    pushParams(next);
  }, [runsOpen, manageCompany, searchParams, pushParams]);

  const runFilters = useMemo(
    () => (runsOpen ? runFiltersFrom(searchParams) : NO_RUN_FILTERS),
    [runsOpen, searchParams],
  );
  const setRunFeed = (filters: RunFeedFilters) => setPlace('activity', view, runFilterParams(filters));

  // A link to a section (#connect-ai, #chat-connections, #ai-server) scrolls
  // there as soon as its part has drawn, then follows it while the cards above
  // load and push it down: each time the section moves, it scrolls again. Up
  // to 6 seconds, and never after the person scrolls on their own.
  useEffect(() => {
    const id = anchor;
    if (!id || !active) return;
    let placed: number | null = null;
    let tries = 0;
    const stop = () => window.clearInterval(timer);
    const timer = window.setInterval(() => {
      tries += 1;
      if (tries > 60) { stop(); return; }
      const target = document.getElementById(id);
      if (!target?.getClientRects().length) return;
      const top = target.getBoundingClientRect().top + window.scrollY;
      // Scroll again whenever it moved, or the first scroll could not reach it yet.
      if (placed === null || top !== placed || Math.abs(target.getBoundingClientRect().top) > 32) {
        target.scrollIntoView({ block: 'start' });
        placed = target.getBoundingClientRect().top + window.scrollY;
      }
    }, 100);
    window.addEventListener('keydown', stop, { once: true });
    window.addEventListener('wheel', stop, { once: true, passive: true });
    window.addEventListener('touchmove', stop, { once: true, passive: true });
    return () => {
      stop();
      window.removeEventListener('keydown', stop);
      window.removeEventListener('wheel', stop);
      window.removeEventListener('touchmove', stop);
    };
  }, [active, anchor, section, view]);

  // Allow Back to restore filters and pending changes. Losing access unmounts a panel immediately.
  if (active && !visited.has(active)) setVisited(new Set(visited).add(active));
  if (!active || redirect) return null;

  const describe = (key: Exclude<AiTab, 'assistant'>) => {
    if (key === 'activity' && !manageCompany) return 'Catch up on recent updates from your agents.';
    if (key === 'agents' && guest) return 'See how your assistant can help with your work.';
    if (key === 'agents' && !manageCompany) return 'Find an agent to help with your work and start a chat.';
    return SUBTITLES[key];
  };
  const subtitle = active === 'assistant' && section === 'overview' && !assistantPending && !hub.assistant?.assistant
    ? 'Check your assistant access and setup options.'
    : active === 'assistant' ? ASSISTANT_SUBTITLES[section] : describe(active);
  const guideButton = (area: 'assistant' | 'agents', detail = false) => {
    if (!guideWorkspace.ready || guestWithout) return null;
    const guide = aiGuideFor(area, access, guideWorkspace.workspace, { fromAgents: !detail && area === 'assistant' });
    return guide && (
      <Button size={detail ? 'md' : 'sm'} variant="secondary" icon={<ICONS.guide size={detail ? 16 : 14} aria-hidden="true" />}
        href={guide.href} aria-label={`Guide, ${guide.label}`}>Guide</Button>
    );
  };
  // Only warm destinations this viewer can open. The clicked panel joins
  // the same read, including the person's saved run filters and timezone.
  const zone = () => profileTimeZone(team.find(m => m.id === teamMemberId));
  const warmActivity = (key: ActivityView) => {
    if (!activityViews.includes(key)) return;
    if (key !== 'runs') return warmAiEntry('activity', hub.access, isDemoMode, key);
    warmReads([
      agentRunFeedRead(runFiltersFrom(new URLSearchParams(lastRuns.current)), null, isDemoMode, RUNS_PAGE_SIZE, zone()),
      isDemoMode ? agentsPauseDemoRead : agentsPauseRead,
    ]);
  };
  const warmTab = (key: AiTab) => {
    if (access?.status !== 'active' || !hub.access[key]) return;
    if (key === 'analytics') {
      if (!isDemoMode && prefsScope) warmAnalytics(prefsScope, zone());
      return;
    }
    if (key === 'activity') {
      activityViews.forEach(warmActivity);
      return;
    }
    warmAiEntry(key, hub.access, isDemoMode);
  };
  const tabs: TabItem<AiTab>[] = aiTabsFor(hub.access).map((key) => ({
    key, label: guest && key === 'agents' ? 'Home' : LABELS[key],
    warm: () => warmTab(key),
  }));
  const onOpenSetup = hub.access.setup ? () => setPlace('setup') : undefined;
  const openAssistant = (next: AssistantView) => setPlace('assistant', next);
  const hire = active === 'agents' && companyHireAllowed(access, isDemoMode);

  const panel = (key: AiTab, children: ReactNode) => hub.access[key] && (key === active || visited.has(key)) && (
    <div role={key === 'assistant' ? undefined : 'tabpanel'} id={tabPanelId('ai', key)}
      aria-labelledby={key === 'assistant' ? undefined : tabId('ai', key)} hidden={key !== active}>
      {/* Preserve the state of visited views without running their effects
          offscreen. The personal form keeps its discard guard mounted. */}
      {key === 'assistant' ? children :
        <Activity mode={key === active ? 'visible' : 'hidden'}>{children}</Activity>}
    </div>
  );
  // A link from a report puts its table first. Filtering keeps the current
  // reading order, and every feed keeps its own pagination and recovery.
  const updates = <AgentUpdatesCard key="updates" paired={activityViews.includes('decided')} />;
  const decisions = activityViews.includes('decided') && (
    <Card key="decisions" toolbar id="agent-decisions" title="Recent decisions" icon={<Clock />}
      action={<span className="text-xs text-zinc-400">Last 30 days</span>}
      scrollBody bodyClassName="border-t border-white/[0.06] @3xl/history:max-h-[clamp(20rem,45dvh,36rem)] @3xl/history:overflow-y-auto">
      <DecidedList onOpenTask={openTask} />
    </Card>
  );
  const history = decisions ? (
    <div key="history" className="@container/history">
      <CardRow className="@3xl/history:grid-cols-2">
        {view === 'decided' ? [decisions, updates] : [updates, decisions]}
      </CardRow>
    </div>
  ) : updates;
  const runs = activityViews.includes('runs') && (
    <RunFeed key="runs" filters={runFilters} onChange={setRunFeed} onOpenTask={openTask} />
  );

  return (
    <div className={`animate-fadeIn ${active === 'agents' ? '' : 'min-h-screen'}`}>
      <Header
        title={pageTitle}
        wrapTitle={personal}
        subtitle={subtitle}
        subtitleOptions={personal ? Object.values(ASSISTANT_SUBTITLES) : aiTabsFor(hub.access).map(describe)}
        back={personal && (
          <HeaderBack href={aiHomeHref('agents', { task: searchParams.get('task') })}>
            {guest ? 'Home' : 'All agents'}
          </HeaderBack>
        )}
        titleAction={personal ? guideButton('assistant', true) : hire && (
          <HeaderCreate noun="agent" href={HIRE_HREF}
            {...(isOwner ? intent(() => warmReads([agentTemplatesRead(isDemoMode), agentTreeRead(isDemoMode)])) : {})} />
        )}
      />

      <div className="space-y-6 p-4 lg:p-6">
        {!personal && <Tabs label="AI" idPrefix="ai" scrollable tabs={tabs} active={active} onChange={(next) => setPlace(next)} />}

        {panel('agents', (
          <div className="space-y-6">
            <AssistantCard hub={hub} guide={guideButton('assistant')} onManage={openAssistant} onOpenSetup={onOpenSetup} />
            {manageCompany ? (
              <>
                <AgentsPauseBanner />
                {teamMemberId && <AgentOrgChart key={teamMemberId} memberId={teamMemberId} guide={guideButton('agents')}
                  onHire={hire ? () => router.push(HIRE_HREF) : undefined}
                  agentsPaused={!!pause.data?.paused_at} agentServerConnected={serverConnected}
                  serverFixHref={isOwner && !isDemoMode ? aiHomeHref('setup', {}, 'ai-server') : undefined}
                  emptyNote={!isOwner ? runBy : undefined} />}
              </>
            ) : !guest && <WhoYouCanAsk runBy={runBy} guide={guideButton('agents')} />}
          </div>
        ))}
        {panel('suggestions', <SuggestionsTab />)}
        {panel('activity', (
          <div className="space-y-6">
            {view === 'runs' ? [runs, history] : [history, runs]}
          </div>
        ))}
        {panel('knowledge', <CompanyKnowledge />)}
        {/* useRemembered reads on mount. Switch the whole report before its first read for another viewer. */}
        {prefsScope && panel('analytics', <AgentAnalytics key={prefsScope.key} prefsScope={prefsScope} />)}
        {panel('budgets', <BudgetsTab />)}
        {panel('setup', <SetupTab active={active === 'setup'} />)}
        {panel('assistant', (
          <YourAssistantTab hub={hub} anchor={anchor} section={section} billing={billing} visible={active === 'assistant'} onChange={openAssistant} onOpenSetup={onOpenSetup} />
        ))}
      </div>
    </div>
  );
}
