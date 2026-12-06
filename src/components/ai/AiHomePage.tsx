'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Plus } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useTaskUrlParam } from '@/lib/use-task-url';
import { useAiHomeState, useAiHub } from '@/lib/use-ai-hub';
import {
  AI_TABS, COMPANY_VIEW_LABELS, COMPANY_VIEW_PARAMS, HIRE_HREF,
  agentUpdatesTab, aiBadgeLabel, aiHomeHref, aiTabFrom, assistantTabLabel, companyRunByLine, companySetup, companyViewFrom, companyViewsFor, type AiTab, type CompanyView,
} from '@/lib/ai-home';
import { NO_RUN_FILTERS, isDateKey, isRunFilterStatus, type RunFeedFilters } from '@/lib/agents-tab';
import { Header } from '@/components/layout/Header';
import { ICONS } from '@/lib/icons';
import { Button } from '@/components/ui/Button';
import { Tabs, SubNav, tabPanelId, tabId, type TabItem } from '@/components/ui/Tabs';
import { AgentsPauseBanner, PauseAllButton } from '@/components/agent/AgentsPauseBanner';
import { RunFeed } from '@/components/agent/runs/RunFeed';
import { AgentAnalytics } from '@/components/agent/analytics/AgentAnalytics';
import { AgentOrgChart } from './AgentOrgChart';
import { AgentUpdatesCard } from './AgentUpdatesCard';
import { CompanyKnowledge } from './CompanyKnowledge';
import { SetupTab } from './SetupTab';
import { BudgetsTab } from './budgets/BudgetsTab';
import { YourAssistantTab } from './YourAssistantTab';
import { CompanySetupCard, useAiServerLive } from './company/CompanySetupCard';
import { NeedsYouStrip } from './company/NeedsYouStrip';
import { WhoYouCanAsk } from './company/WhoYouCanAsk';
import { aiGuideFor } from './ai-guide-links';
import { useGuideWorkspace } from '@/components/guides/use-guide-workspace';

/** Company AI for someone who does not manage agents: who they can ask, and its knowledge. */
const KNOWLEDGE_SUBTITLE = 'The company agents you can ask, and what everyone here should know.';

const SUBTITLES: Record<AiTab, string> = {
  assistant: 'Your own AI: what it needs from you, and the tools you connect.',
  company: 'The company\'s agents, who they work for, and what they need from people.',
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

/**
 * AI: the one place for everything AI (lib/ai-home). Three parts as
 * underline tabs, each its own ?tab= so it can be linked to: Your
 * assistant, Company AI (Agent updates on top, then Agents, Runs, Analytics and
 * Knowledge as views, ?view=; the Agents view opens with the first-run
 * checklist or health line for an Owner and Needs you as one strip, so it
 * shows once; people who do not manage agents get who they can ask and
 * Knowledge), Budgets (whoever manages AI budgets) and Setup. A part someone cannot see falls back to their
 * first. Tab and view switches are instant (pushState, no server trip) and
 * each part stays mounted once opened. A task opens over it (the shell's peek, ?task= in the URL).
 */
export function AiHomePage() {
  const { team } = useApp();
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const hub = useAiHub();
  const guideWorkspace = useGuideWorkspace();
  const state = useAiHomeState(hub);
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { openTask } = useTaskUrlParam();
  const active = aiTabFrom(searchParams.get('tab'), hub.access);
  const companyViews = companyViewsFor(hub.access);
  const view = companyViewFrom(searchParams.get('view'), hub.access);
  const manageCompany = hub.access.companyAgents;
  const canHire = state.canHire;
  // A guest (a client) without an assistant is never offered one: their page is "Your AI"
  // (what agents need from them and their own AI tools), with no assistant guide.
  const guestWithout = access?.role === 'guest' && !hub.assistant?.assistant;
  const assistantsOn = hub.access.assistantContent && !guestWithout;
  // A guest (a client) sees their own assistant here, under its name, never "agents".
  const pageTitle = access?.role === 'guest' ? assistantTabLabel(assistantsOn, hub.assistant?.label) : 'AI Agents';
  const isOwner = access?.role === 'owner';
  // The AI server's heartbeat (an Owner's read): the first-run checklist's live state.
  const aiServer = useAiServerLive(isOwner && !isDemoMode && hub.access.company);
  const setup = companySetup(state, { serverLive: aiServer.live, demo: isDemoMode });
  // An Owner still working through company AI's three steps.
  const settingUp = isOwner && setup.mode === 'checklist';
  // Who runs company AI, by name, for someone who cannot set it up.
  const ownerNames = useMemo(() => team.filter((m) => m.role === 'owner' && m.status !== 'suspended').map((m) => m.name), [team]);
  const runBy = companyRunByLine(ownerNames, { manageAgents: manageCompany });

  const pushParams = useCallback((next: URLSearchParams) => {
    const query = next.toString();
    window.history.pushState(null, '', query ? `${pathname}?${query}` : pathname);
  }, [pathname]);

  // Each view's own params as they were when it was left, so going back restores them (the Runs filters).
  const lastParams = useRef<Partial<Record<CompanyView, Record<string, string>>>>({});
  const setPlace = useCallback((tab: AiTab, nextView?: CompanyView, params: Record<string, string | null> = {}) => {
    const current = companyViewFrom(searchParams.get('view'), hub.access);
    lastParams.current[current] = Object.fromEntries(COMPANY_VIEW_PARAMS[current].flatMap((key) => {
      const value = searchParams.get(key);
      return value ? [[key, value]] : [];
    }));
    const next = new URLSearchParams(searchParams.toString());
    for (const key of ['view', ...new Set(Object.values(COMPANY_VIEW_PARAMS).flat())]) next.delete(key);
    next.set('tab', tab);
    if (tab === 'company' && nextView && nextView !== companyViewsFor(hub.access)[0]) next.set('view', nextView);
    if (tab === 'company' && nextView) {
      const restored = Object.keys(params).length ? {} : lastParams.current[nextView] ?? {};
      for (const [key, value] of Object.entries({ ...restored, ...params })) if (value) next.set(key, value);
    }
    pushParams(next);
  }, [searchParams, pushParams, hub.access]);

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
    const id = window.location.hash.slice(1);
    if (!id || !active) return;
    let placed: number | null = null;
    let tries = 0;
    const stop = () => window.clearInterval(timer);
    const timer = window.setInterval(() => {
      tries += 1;
      if (tries > 60) { stop(); return; }
      const target = document.getElementById(id);
      if (!target) return;
      const top = target.getBoundingClientRect().top + window.scrollY;
      // Scroll again whenever it moved, or the first scroll could not reach it yet.
      if (placed === null || top !== placed || Math.abs(target.getBoundingClientRect().top) > 32) {
        target.scrollIntoView({ block: 'start' });
        placed = target.getBoundingClientRect().top + window.scrollY;
      }
    }, 100);
    window.addEventListener('wheel', stop, { once: true, passive: true });
    window.addEventListener('touchmove', stop, { once: true, passive: true });
    return () => {
      stop();
      window.removeEventListener('wheel', stop);
      window.removeEventListener('touchmove', stop);
    };
  }, [active]);

  // Each part and view stays mounted once opened (filters and scroll survive a switch).
  const [visited, setVisited] = useState<Set<string>>(() => new Set());
  const marks = [active ?? '', active === 'company' ? `company:${view}` : ''].filter(Boolean);
  if (marks.some((m) => !visited.has(m))) setVisited(new Set([...visited, ...marks]));

  if (!active) return null;

  // How your assistant / company AI works: this tab's guide, only when this person may read it.
  const guide = guideWorkspace.ready && !(guestWithout && active === 'assistant') ? aiGuideFor(active, access, guideWorkspace.workspace) : null;

  const tabs: TabItem<AiTab>[] = AI_TABS.filter((tab) => hub.access[tab]).map((key) => {
    // A tab's number: its Needs you, plus unread agent updates on the tab that lists them.
    const updates = key === agentUpdatesTab(hub.access) ? hub.updates : 0;
    if (key === 'assistant') {
      const needs = hub.mine.items.length;
      const count = needs + updates;
      return { key, label: assistantTabLabel(assistantsOn, hub.assistant?.label), ...(count ? { badge: { count, label: aiBadgeLabel(needs, updates) } } : {}) };
    }
    if (key === 'company') {
      const needs = hub.company.items.length;
      const count = needs + updates;
      return { key, label: 'Company AI', ...(count ? { badge: { count, label: aiBadgeLabel(needs, updates) } } : {}) };
    }
    if (key === 'budgets') return { key, label: 'Budgets' };
    return { key, label: 'Setup' };
  });

  const panel = (key: AiTab, children: ReactNode) => (key === active || visited.has(key)) && (
    <div role="tabpanel" id={tabPanelId('ai', key)} aria-labelledby={tabId('ai', key)} hidden={key !== active}>
      {children}
    </div>
  );
  const viewPanel = (key: CompanyView, children: ReactNode) => (key === view || visited.has(`company:${key}`)) && (
    <div hidden={key !== view}>{children}</div>
  );


  return (
    <div className="animate-fadeIn min-h-screen">
      <Header
        title={pageTitle}
        subtitle={<span className="hidden sm:inline">{active === 'company' && !manageCompany ? KNOWLEDGE_SUBTITLE : guestWithout && active === 'assistant' ? GUEST_SUBTITLE : SUBTITLES[active]}</span>}
        actions={(
          <div className="flex items-center gap-2">
            {guide && <Button variant="secondary" icon={<ICONS.guide size={16} aria-hidden="true" />} href={guide.href} aria-label={guide.label}>Guide</Button>}
            {/* In-app chat with your assistant and company agents (components/chat). */}
            <Button variant="secondary" icon={<ICONS.chats size={16} aria-hidden="true" />} href="/ai/chat">Chats</Button>
            {active === 'company' && manageCompany && <PauseAllButton />}
            {active === 'company' && manageCompany && canHire && <Button icon={<Plus size={16} aria-hidden="true" />} href={HIRE_HREF}>Hire an agent</Button>}
          </div>
        )}
      />

      <div className="space-y-6 p-4 lg:p-6">
        <Tabs label="AI" idPrefix="ai" tabs={tabs} active={active} onChange={(tab) => setPlace(tab, tab === 'company' ? view : undefined)} />

        {panel('assistant', (
          <YourAssistantTab hub={hub} onOpenTask={openTask} onOpenSetup={hub.access.setup ? () => setPlace('setup') : undefined} />
        ))}
        {panel('company', (
          <div className="space-y-6">
            {/* Someone who does not manage agents: the agents they may message, and who runs company AI. */}
            {!manageCompany && <WhoYouCanAsk runBy={runBy} />}
            {/* An Owner's first run leads the page: the three steps come before notices and views,
                so the first thing they see is what to do next. Once done it is one health line, in Agents. */}
            {settingUp && <CompanySetupCard setup={setup} state={state} server={aiServer} />}
            {manageCompany && (
              <>
                <AgentsPauseBanner />
                {/* Agents' own notices for someone who manages them (never in Notifications); everyone else reads theirs on Your assistant. */}
                <AgentUpdatesCard />
                <SubNav label="Company AI views" active={view} onChange={(next) => setPlace('company', next)}
                  items={companyViews.map((key) => ({ key, label: COMPANY_VIEW_LABELS[key] }))} />
              </>
            )}
            {viewPanel('agents', (
              <div className="space-y-6">
                {/* Once set up: one health line (AI server, agents running, chat). */}
                {isOwner && !settingUp && <CompanySetupCard setup={setup} state={state} server={aiServer} />}
                {/* Needs you shows once in AI: here, folded to one line until opened. */}
                <NeedsYouStrip needs={hub.company.needs} items={hub.company.items} onOpenTask={openTask} />
                <AgentOrgChart onHire={canHire ? () => router.push(HIRE_HREF) : undefined}
                  agentsPaused={state.agentsPaused} agentServerConnected={state.aiServer.agents}
                  serverFixHref={isOwner && !isDemoMode ? aiHomeHref('setup', {}, 'ai-server') : undefined}
                  emptyNote={setup.mode === 'ask' ? runBy : undefined} />
              </div>
            ))}
            {viewPanel('runs', <RunFeed filters={runFilters} onChange={setRunFeed} onOpenTask={openTask} />)}
            {viewPanel('analytics', <AgentAnalytics />)}
            {viewPanel('knowledge', <CompanyKnowledge />)}
          </div>
        ))}
        {panel('budgets', <BudgetsTab />)}
        {panel('setup', <SetupTab />)}
      </div>

    </div>
  );
}
