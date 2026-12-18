'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft, Plus } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useTaskUrlParam } from '@/lib/use-task-url';
import { useAiHomeState, useAiHub } from '@/lib/use-ai-hub';
import {
  HIRE_HREF, RUN_PARAMS, activityViewFrom, activityViewsFor, aiHomeHref, aiTabFrom, aiTabsFor, assistantTabLabel,
  assistantViewFrom, companyRunByLine, companySetup, legacyNeedsHref, type AiTab, type ActivityView, type AssistantView,
} from '@/lib/ai-home';
import { NO_RUN_FILTERS, isDateKey, isRunFilterStatus, type RunFeedFilters } from '@/lib/agents-tab';
import { Header } from '@/components/layout/Header';
import { ICONS } from '@/lib/icons';
import { Button } from '@/components/ui/Button';
import { Tabs, SubNav, tabPanelId, tabId, type TabItem } from '@/components/ui/Tabs';
import { AgentsPauseBanner } from '@/components/agent/AgentsPauseBanner';
import { RunFeed } from '@/components/agent/runs/RunFeed';
import { AgentAnalytics } from '@/components/agent/analytics/AgentAnalytics';
import { AgentOrgChart } from './AgentOrgChart';
import { AgentUpdatesCard } from './AgentUpdatesCard';
import { CompanyKnowledge } from './CompanyKnowledge';
import { SetupTab } from './SetupTab';
import { BudgetsTab } from './budgets/BudgetsTab';
import { AssistantCard, YourAssistantTab } from './YourAssistantTab';
import { useAssistantAccessRefresh } from '@/lib/reads';
import { CompanySetupCard, useAiServerLive } from './company/CompanySetupCard';
import { DecidedList } from '@/components/agent/NeedsYouView';
import { SuggestionsTab } from './SuggestionsTab';
import { WhoYouCanAsk } from './company/WhoYouCanAsk';
import { aiGuideFor } from './ai-guide-links';
import { useGuideWorkspace } from '@/components/guides/use-guide-workspace';

const LABELS: Record<AiTab, string> = {
  agents: 'Agents', suggestions: 'Suggestions', activity: 'Activity', knowledge: 'Knowledge',
  analytics: 'Analytics', budgets: 'Budgets', setup: 'Setup', assistant: 'Your assistant',
};

const ACTIVITY_LABELS: Record<ActivityView, string> = { updates: 'Updates', runs: 'Runs', decided: 'Decided' };

const SUBTITLES: Record<AiTab, ReactNode> = {
  agents: <>Chat with your agents or manage their profiles. Questions and approvals are in <Link href="/my-tasks" className="text-brand-300 hover:underline">My Tasks</Link>.</>,
  assistant: 'Manage your assistant and the tools you connect.',
  suggestions: 'Ideas from your agents. Choose which ones to turn into tasks.',
  activity: 'See what your agents have been working on.',
  knowledge: 'Shared instructions and information for your company agents.',
  analytics: 'See how your agents use time and what their work costs.',
  budgets: 'Monthly AI budgets for roles, people and agents, and what each has used.',
  setup: 'Turn on assistants, connect your AI server and chat apps.',
};

function runFiltersFrom(params: URLSearchParams): RunFeedFilters {
  const status = params.get('status');
  const from = params.get('from');
  const to = params.get('to');
  // An old ?page= is ignored: the list starts at the newest and grows with Show more.
  return {
    agentId: params.get('agent'),
    status: isRunFilterStatus(status) ? status : null,
    projectId: params.get('project'),
    from: isDateKey(from) ? from : null,
    to: isDateKey(to) ? to : null,
  };
}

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
  const { team } = useApp();
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  const hub = useAiHub();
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
  const section = assistantViewFrom(requestedView, anchor);
  const activityViews = activityViewsFor(hub.access);
  const view = activityViewFrom(anchor === 'agent-updates' || tab === 'updates' ? null : requestedView, hub.access);
  const manageCompany = hub.access.companyAgents;
  const companyOpen = manageCompany && active === 'agents';
  const state = useAiHomeState(hub, companyOpen);
  const guest = access?.role === 'guest';
  const guestWithout = guest && !hub.assistant?.assistant;
  const personal = active === 'assistant';
  useAssistantAccessRefresh((personal || active === 'agents') && !!hub.assistant?.assistant);
  const assistantLabel = assistantTabLabel(hub.access.assistantContent && !guestWithout, hub.assistant?.label);
  const pageTitle = personal ? hub.assistant?.assistant?.name || assistantLabel : guest ? assistantLabel : 'AI Agents';
  const subtitle = guest && active === 'agents' ? 'Your assistant and connected tools.' : active ? SUBTITLES[active] : '';
  const isOwner = access?.role === 'owner';
  // The AI server's heartbeat (an Owner's read): the first-run checklist's live state.
  const aiServer = useAiServerLive(isOwner && !isDemoMode && companyOpen);
  const setup = companySetup(state, { serverLive: aiServer.live, demo: isDemoMode });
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
  const runsOpen = active === 'activity' && view === 'runs';
  const lastRuns = useRef<Record<string, string>>({});
  const setPlace = useCallback((tab: AiTab, nextView?: ActivityView | AssistantView, params?: Record<string, string | null>) => {
    const next = new URLSearchParams(searchParams.toString());
    if (runsOpen) {
      lastRuns.current = Object.fromEntries([...next].filter(([key]) => RUN_PARAMS.includes(key)));
    }
    for (const key of ['view', 'action', ...RUN_PARAMS]) next.delete(key);
    next.set('tab', tab);
    if (nextView && nextView !== 'overview' && nextView !== 'updates') next.set('view', nextView);
    if (tab === 'activity' && nextView === 'runs') {
      for (const [key, value] of Object.entries(params ?? lastRuns.current)) if (value) next.set(key, value);
    }
    pushParams(next);
  }, [runsOpen, searchParams, pushParams]);

  const runFilters = useMemo(
    () => (runsOpen ? runFiltersFrom(searchParams) : NO_RUN_FILTERS),
    [runsOpen, searchParams],
  );
  const setRunFeed = useCallback((filters: RunFeedFilters) => setPlace('activity', 'runs', {
    agent: filters.agentId,
    status: filters.status,
    project: filters.projectId,
    from: filters.from ?? null,
    to: filters.to ?? null,
    page: null,
  }), [setPlace]);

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
  const marks = [active, active === 'activity' && `activity:${view}`].filter((m): m is string => !!m);
  if (marks.some((m) => !visited.has(m))) setVisited(new Set([...visited, ...marks]));
  if (!active || redirect) return null;

  const guideTab = guest && active === 'agents' ? 'assistant' : active;
  const guide = guideWorkspace.ready && !guestWithout ? aiGuideFor(guideTab, access, guideWorkspace.workspace) : null;
  const tabs: TabItem<AiTab>[] = aiTabsFor(hub.access).map((key) => ({
    key, label: guest && key === 'agents' ? 'Home' : LABELS[key],
  }));
  const onOpenSetup = hub.access.setup ? () => setPlace('setup') : undefined;
  const openAssistant = (next: AssistantView) => setPlace('assistant', next);
  const hire = state.canHire && manageCompany && active === 'agents';

  const panel = (key: AiTab, children: ReactNode) => hub.access[key] && (key === active || visited.has(key)) && (
    <div role={key === 'assistant' ? undefined : 'tabpanel'} id={tabPanelId('ai', key)}
      aria-labelledby={key === 'assistant' ? undefined : tabId('ai', key)} hidden={key !== active}>
      {children}
    </div>
  );
  const activityPanel = (key: ActivityView, children: ReactNode) =>
    activityViews.includes(key) && ((active === 'activity' && key === view) || visited.has(`activity:${key}`)) && (
      <div hidden={key !== view}>{children}</div>
    );

  return (
    <div className="animate-fadeIn min-h-screen">
      <Header
        title={pageTitle}
        subtitle={<span className="hidden sm:inline">{subtitle}</span>}
        actions={(
          <>
            {personal && (
              <Button variant="ghost" icon={<ArrowLeft size={16} aria-hidden="true" />}
                href={aiHomeHref('agents', { task: searchParams.get('task') })}>{guest ? 'Home' : 'All agents'}</Button>
            )}
            {guide && <Button variant="secondary" icon={<ICONS.guide size={16} aria-hidden="true" />} href={guide.href} aria-label={guide.label}>Guide</Button>}
            {hire && <Button icon={<Plus size={16} aria-hidden="true" />} href={HIRE_HREF}>Hire an agent</Button>}
          </>
        )}
      />

      <div className="space-y-6 p-4 lg:p-6">
        {!personal && <Tabs label="AI" idPrefix="ai" scrollable tabs={tabs} active={active} onChange={(next) => setPlace(next)} />}

        {panel('agents', (
          <div className="space-y-6">
            <AssistantCard hub={hub} onManage={openAssistant} onOpenSetup={onOpenSetup} />
            {manageCompany ? (
              <>
                <AgentsPauseBanner />
                {isOwner && <CompanySetupCard setup={setup} state={state} server={aiServer} />}
                {teamMemberId && <AgentOrgChart key={teamMemberId} memberId={teamMemberId} onHire={hire ? () => router.push(HIRE_HREF) : undefined}
                  agentsPaused={state.agentsPaused} agentServerConnected={state.aiServer.agents}
                  serverFixHref={isOwner && !isDemoMode ? aiHomeHref('setup', {}, 'ai-server') : undefined}
                  emptyNote={setup.mode === 'ask' ? runBy : undefined} />}
              </>
            ) : !guest && <WhoYouCanAsk runBy={runBy} />}
          </div>
        ))}
        {panel('suggestions', <SuggestionsTab />)}
        {panel('activity', (
          <div className="space-y-6">
            {activityViews.length > 1 && (
              <SubNav label="Activity views" active={view} onChange={(next) => setPlace('activity', next)}
                items={activityViews.map((key) => ({ key, label: ACTIVITY_LABELS[key] }))} />
            )}
            {activityPanel('updates', <AgentUpdatesCard />)}
            {activityPanel('runs', <RunFeed filters={runFilters} onChange={setRunFeed} onOpenTask={openTask} />)}
            {activityPanel('decided', <DecidedList onOpenTask={openTask} />)}
          </div>
        ))}
        {panel('knowledge', <CompanyKnowledge />)}
        {panel('analytics', <AgentAnalytics />)}
        {panel('budgets', <BudgetsTab />)}
        {panel('setup', <SetupTab />)}
        {panel('assistant', (
          <YourAssistantTab hub={hub} anchor={anchor} section={section} onChange={openAssistant} onOpenSetup={onOpenSetup} />
        ))}
      </div>
    </div>
  );
}
