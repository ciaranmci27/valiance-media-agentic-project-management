'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Plus } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useTaskUrlParam } from '@/lib/use-task-url';
import { useAiHomeState, useAiHub } from '@/lib/use-ai-hub';
import {
  AI_TABS, COMPANY_VIEW_LABELS, COMPANY_VIEW_PARAMS, HIRE_HREF,
  aiBadgeLabel, aiHomeHref, aiTabFrom, assistantTabLabel, assistantViewFrom, companyRunByLine, companySetup, companyViewFrom, companyViewsFor, type AiTab, type AssistantView, type CompanyView,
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
import { YourAssistantTab } from './YourAssistantTab';
import { CompanySetupCard, useAiServerLive } from './company/CompanySetupCard';
import { NeedsYouView } from '@/components/agent/NeedsYouView';
import { WhoYouCanAsk } from './company/WhoYouCanAsk';
import { aiGuideFor } from './ai-guide-links';
import { useGuideWorkspace } from '@/components/guides/use-guide-workspace';

/** Company AI for someone who does not manage agents: who they can ask, and its knowledge. */
const KNOWLEDGE_SUBTITLE = 'The company agents you can ask, and what everyone here should know.';

const SUBTITLES: Record<AiTab, string> = {
  assistant: 'Talk to your assistant and review work waiting for you.',
  updates: 'New drafts, suggestions and changes to your agents.',
  analytics: 'See how your agents use time and what their work costs.',
  company: 'Manage your team’s agents, review their work and share knowledge.',
  budgets: 'Monthly AI budgets for roles, people and agents, and what each has used.',
  setup: 'Turn on assistants, connect your AI server and chat apps.',
};

/** A guest without an assistant: what agents need from them, and the AI tools they connect. */
const GUEST_SUBTITLE = 'What agents need from you, and the AI tools you connect.';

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
  const active = aiTabFrom(searchParams.get('tab'), hub.access, searchParams.get('view'), anchor);
  const section = assistantViewFrom(searchParams.get('view'), anchor);
  const companyViews = companyViewsFor(hub.access);
  const view = companyViewFrom(searchParams.get('view'), hub.access, anchor);
  const manageCompany = hub.access.companyAgents;
  const companyOpen = manageCompany && (active === 'company' || visited.has('company'));
  const state = useAiHomeState(hub, companyOpen);
  const canHire = state.canHire;
  // A guest (a client) without an assistant is never offered one: their page is "Your AI"
  // (what agents need from them and their own AI tools), with no assistant guide.
  const guestWithout = access?.role === 'guest' && !hub.assistant?.assistant;
  const assistantsOn = hub.access.assistantContent && !guestWithout;
  // A guest (a client) sees their own assistant here, under its name, never "agents".
  const pageTitle = access?.role === 'guest' ? assistantTabLabel(assistantsOn, hub.assistant?.label) : 'AI Agents';
  const subtitle = active === 'assistant' && !assistantsOn ? GUEST_SUBTITLE
    : active === 'company' && !manageCompany ? KNOWLEDGE_SUBTITLE
      : active ? SUBTITLES[active] : '';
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
  const lastRuns = useRef<Record<string, string>>({});
  const setPlace = useCallback((tab: AiTab, nextView?: CompanyView | AssistantView, params?: Record<string, string | null>) => {
    const next = new URLSearchParams(searchParams.toString());
    if (active === 'company' && view === 'runs') {
      lastRuns.current = Object.fromEntries([...next].filter(([key]) => COMPANY_VIEW_PARAMS.runs.includes(key)));
    }
    for (const key of ['view', ...COMPANY_VIEW_PARAMS.runs]) next.delete(key);
    next.set('tab', tab);
    if (nextView && nextView !== (tab === 'company' ? companyViews[0] : 'overview')) next.set('view', nextView);
    if (tab === 'company' && nextView === 'runs') {
      for (const [key, value] of Object.entries(params ?? lastRuns.current)) if (value) next.set(key, value);
    }
    pushParams(next);
  }, [active, view, companyViews, searchParams, pushParams]);

  const runFilters = useMemo(
    () => (active === 'company' && view === 'runs' ? runFiltersFrom(searchParams) : NO_RUN_FILTERS),
    [active, view, searchParams],
  );
  const setRunFeed = useCallback((filters: RunFeedFilters) => setPlace('company', 'runs', {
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

  // Each part and view stays mounted once opened (filters and scroll survive a switch).
  const marks = [active ?? '', active === 'company' ? `company:${view}` : ''].filter(Boolean);
  if (marks.some((m) => !visited.has(m))) setVisited(new Set([...visited, ...marks]));

  if (!active) return null;

  // How your assistant / company AI works: this tab's guide, only when this person may read it.
  const guide = guideWorkspace.ready && !(guestWithout && active === 'assistant') ? aiGuideFor(active, access, guideWorkspace.workspace) : null;

  const labels: Record<AiTab, string> = {
    assistant: assistantTabLabel(assistantsOn, hub.assistant?.label),
    company: 'Company AI', updates: 'Updates', analytics: 'Analytics', budgets: 'Budgets', setup: 'Setup',
  };
  const tabs: TabItem<AiTab>[] = AI_TABS.filter((tab) => hub.access[tab]).map((key) => {
    const needs = key === 'assistant' ? hub.mine.items.length : key === 'company' ? hub.company.items.length : 0;
    const updates = key === 'updates' ? hub.updates : 0;
    const count = needs + updates;
    return { key, label: labels[key], ...(count ? { badge: { count, label: aiBadgeLabel(needs, updates) } } : {}) };
  });

  const panel = (key: AiTab, children: ReactNode) => hub.access[key] && (key === active || visited.has(key)) && (
    <div role="tabpanel" id={tabPanelId('ai', key)} aria-labelledby={tabId('ai', key)} hidden={key !== active}>
      {children}
    </div>
  );
  const viewPanel = (key: CompanyView, children: ReactNode) => companyViews.includes(key) && ((active === 'company' && key === view) || visited.has(`company:${key}`)) && (
    <div hidden={key !== view}>{children}</div>
  );

  return (
    <div className="animate-fadeIn min-h-screen">
      <Header
        title={pageTitle}
        subtitle={<span className="hidden sm:inline">{subtitle}</span>}
        actions={(
          <>
            {guide && <Button variant="secondary" icon={<ICONS.guide size={16} aria-hidden="true" />} href={guide.href} aria-label={guide.label}>Guide</Button>}
            {active === 'company' && manageCompany && canHire && <Button icon={<Plus size={16} aria-hidden="true" />} href={HIRE_HREF}>Hire an agent</Button>}
          </>
        )}
      />

      <div className="space-y-6 p-4 lg:p-6">
        <Tabs label="AI" idPrefix="ai" tabs={tabs} active={active} onChange={(tab) => setPlace(tab)} />

        {panel('assistant', (
          <YourAssistantTab hub={hub} anchor={anchor} section={section} onChange={(next) => setPlace('assistant', next)}
            onOpenTask={openTask} onOpenSetup={hub.access.setup ? () => setPlace('setup') : undefined} />
        ))}
        {panel('company', (
          <div className="space-y-6">
            {manageCompany ? (
              <SubNav label="Company AI views" active={view} onChange={(next) => setPlace('company', next)}
                items={companyViews.map((key) => ({ key, label: COMPANY_VIEW_LABELS[key],
                  count: key === 'needs' ? hub.company.items.length : undefined }))} />
            ) : <WhoYouCanAsk runBy={runBy} />}
            {manageCompany && <AgentsPauseBanner />}
            {viewPanel('agents', (
              <div className="space-y-6">
                {isOwner && <CompanySetupCard setup={setup} state={state} server={aiServer} />}
                {teamMemberId && <AgentOrgChart key={teamMemberId} memberId={teamMemberId} onHire={canHire ? () => router.push(HIRE_HREF) : undefined}
                  agentsPaused={state.agentsPaused} agentServerConnected={state.aiServer.agents}
                  serverFixHref={isOwner && !isDemoMode ? aiHomeHref('setup', {}, 'ai-server') : undefined}
                  emptyNote={setup.mode === 'ask' ? runBy : undefined} />}
              </div>
            ))}
            {viewPanel('needs', <NeedsYouView scope="company" needs={hub.company.needs} items={hub.company.items}
              onOpenTask={openTask} onSeeAgents={() => setPlace('company', 'agents')} />)}
            {viewPanel('runs', <RunFeed filters={runFilters} onChange={setRunFeed} onOpenTask={openTask} />)}
            {viewPanel('knowledge', <CompanyKnowledge />)}
          </div>
        ))}
        {panel('updates', <AgentUpdatesCard />)}
        {panel('analytics', <AgentAnalytics />)}
        {panel('budgets', <BudgetsTab />)}
        {panel('setup', <SetupTab />)}
      </div>

    </div>
  );
}
