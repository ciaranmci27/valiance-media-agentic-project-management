'use client';

import { GroupLabel } from '@/components/ui/GroupLabel';
import { useState, useEffect, useMemo, useRef } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import {
  LayoutDashboard,
  FolderKanban,
  Users,
  Plus,
  X,
  LogOut,
  Target,
  UserCircle,
  ListTodo,
  Bell,
  ChevronDown,
  DollarSign,
  Clock,
  Wallet,
  Inbox,
  Search,
} from 'lucide-react';
import { useApp } from '@/lib/store';
import { ICONS } from '@/lib/icons';
import { AI_HOME, aiBadgeLabel, aiNavEntry } from '@/lib/ai-home';
import { useAiHub } from '@/lib/use-ai-hub';
import { bellCountLabel } from '@/lib/notifications';
import { BellPopover, useBell } from '@/components/notifications/BellPopover';
import { useNotificationsScope } from '@/lib/use-updates';
import { useNeedsYou } from '@/lib/use-needs-you';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { Avatar } from '@/components/ui/Avatar';
import { Logo } from '@/components/ui/Logo';
import { Tooltip } from '@/components/ui/Tooltip';
import { LivePulse } from '@/components/ui/LivePulse';
import { inboxAttentionRead, inboxLandingRead, unreadNotificationsRead, useIntent, useWarmActiveProjects, useWarmProject } from '@/lib/reads';
import { useRead, warmRead } from '@/lib/query-cache';
import { CountBadge, type CountBadgeTone } from '@/components/ui/CountBadge';
import { isRunning } from '@/lib/time-entry-utils';
import { useBrand } from '@/lib/brand/context';
import { canOpenInbox, hasPermission, isModuleEnabled } from '@/lib/access-control';
import { financeViews, type FinanceEntryKind } from '@/lib/finance/finance-views';
import { reminderGroup } from '@/lib/reminders';
import { placeNavItems } from '@/lib/extensions/registry';
import { navActive } from '@/lib/nav';
import { activeHomeNavTab, homeNavTabs, type ProjectView } from '@/lib/project-tabs';
import { useProjectExperience } from '@/components/projects/useProjectExperience';
import { projectDestination, resolveExperience } from '@/lib/project-experience';
import { useProjectViews } from '@/components/projects/use-project-views';
import { AiNudgeCard } from './AiNudge';
import { openQuickSearch } from './QuickSearch';
import { useCustomNavItems } from '@/lib/extensions/hooks';
import type { InboxAttention } from '@/lib/communications/inbox-view';
import { useOwnerUpdateSignal } from '@/components/settings/updates/use-owner-updates';
import { UpdateIndicator } from '@/components/settings/updates/UpdateIndicator';

export function Sidebar() {
  const pathname = usePathname();
  // The profile row opens Settings, so it reads active anywhere in that area.
  const inSettings = pathname === '/settings' || pathname.startsWith('/settings/');
  const searchParams = useSearchParams();
  // Lists here show what Settings > Workspace > Projects shows (<name> only: the home project).
  const { visibleProjects: projects, team, loading, timeEntries, reminders, homeOnly, getProject } = useApp();
  const { user, teamMemberId, access, signOut } = useAuth();
  const customNavItems = useCustomNavItems();
  const brand = useBrand();

  // Active projects open instantly: their Overview reads are warmed after
  // boot, and again on pointing at a project here.
  const warmProject = useWarmProject();
  // Active projects in the sidebar read A to Z, wherever they are listed.
  const activeProjects = useMemo(
    () => projects
      .filter(p => p.status === 'active')
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })),
    [projects],
  );
  const activeProjectIds = useMemo(() => activeProjects.map(p => p.id), [activeProjects]);
  useWarmActiveProjects(activeProjectIds, !loading);

  // Project IDs where the current user has an actively-running timer. Used
  // to surface a green pulse next to the project's row in the sidebar so the
  // user can see at a glance which projects they're clocked into.
  const isTimeEnabled = isModuleEnabled(access, 'time');
  const myRunningProjectIds = useMemo(() => {
    if (!teamMemberId || !isTimeEnabled) return new Set<string>();
    const ids = new Set<string>();
    for (const te of timeEntries) {
      if (te.member_id === teamMemberId && isRunning(te)) ids.add(te.project_id);
    }
    return ids;
  }, [timeEntries, teamMemberId, isTimeEnabled]);
  const { isEnvForcedDemo, isDemoMode } = useDemo();
  const [isOpen, setIsOpen] = useState(false);
  // With projects as a menu (Settings > Workspace > Sidebar), the Projects item
  // folds every active project under it. Closed each time the app loads; it
  // stays as set while moving between pages. The active projects section is
  // its own option, with either style.
  const projectsAsMenu = brand.sidebarProjects === 'menu';
  const showActiveProjects = brand.sidebarActiveProjects;
  const [projectsOpen, setProjectsOpen] = useState(false);

  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!isOpen) return;
    const trigger = document.activeElement;
    closeButton.current?.focus();
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) setIsOpen(false);
    };
    const desktop = window.matchMedia('(min-width: 1024px)');
    const reset = () => setIsOpen(false);
    window.addEventListener('keydown', escape);
    desktop.addEventListener('change', reset);
    return () => {
      window.removeEventListener('keydown', escape);
      desktop.removeEventListener('change', reset);
      if (trigger instanceof HTMLElement && !desktop.matches && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [isOpen]);

  // Listen for the Header's hamburger button event
  useEffect(() => {
    const open = () => setIsOpen(true);
    window.addEventListener('open-sidebar', open);
    return () => window.removeEventListener('open-sidebar', open);
  }, []);

  // The tabs' counts are cached reads (reads.ts): live sync refreshes them as
  // notifications and inbox rows change, never a refetch per route change,
  // and the action layer's own writes mark them stale. Unread notifications
  // leave out receipts (a question asked to you is counted once, in Needs
  // you) and, for someone with AI Agents, agents' own notices (they live
  // there): the bell and the AI entry never count the same thing.
  const notificationsScope = useNotificationsScope();
  const unreadNotifications = useRead(unreadNotificationsRead(isDemoMode, notificationsScope)).data ?? 0;
  const canReadInbox = canOpenInbox(access);
  const inboxAttention = useRead(canReadInbox ? inboxAttentionRead(isDemoMode) : null).data ?? NO_ATTENTION;
  // Pointing at a tab warms its landing screen.
  const intent = useIntent();
  const warmTab = (href: string) => (href === '/inbox' && canReadInbox
    ? intent(() => void warmRead(inboxLandingRead(null, isDemoMode)))
    : {});

  // Owners only (no request for anyone else): an update's progress, or a new version, beside Settings.
  const updateSignal = useOwnerUpdateSignal();

  const currentMember = team.find(m => m.id === teamMemberId);
  const displayName = currentMember?.name || user?.user_metadata?.display_name || user?.email?.split('@')[0] || 'User';
  const displayRole = access?.role || currentMember?.role || 'member';

  // One AI entry for everything AI (your assistant, Company AI, Setup), its
  // badge the AI home's Needs you: what agents wait on this person for, each
  // thing once (useAiHub, the same answer the page lists), plus unread agent
  // updates (agents' own notices, listed there). The bell never counts either,
  // so the two numbers never share a fact.
  const aiHub = useAiHub();
  // A guest gets their own assistant only, under its name, and only when they have one (aiNavEntry).
  const aiNav = aiNavEntry(
    { role: access?.role, agentsOn: isModuleEnabled(access, 'agents'), assistantsOn: aiHub.access.assistantContent, manageAgents: hasPermission(access, 'agents.manage') },
    { hasAssistant: !!aiHub.assistant?.assistant, assistantLabel: aiHub.assistant?.label },
  );
  const aiEntry: NavEntry | null = aiNav
    ? { href: AI_HOME, icon: ICONS.agent, label: aiNav.label, count: { value: aiHub.badge, label: aiBadgeLabel(aiHub.count, aiHub.updates), tone: 'brand' } }
    : null;
  // Radar's badge answers "does anything need me?" before the click: the
  // same useNeedsYou My Tasks lists, so they cannot disagree. Suggestions are
  // excluded on purpose: the AI entry's own badge already counts them, and
  // one signal per fact is the rule (the bell counts none of it either).
  const needsYou = useNeedsYou();
  const radarCount = needsYou.count;

  // Your reminders that want you now (overdue or due today): rows in My
  // Tasks' Needs you now, so they count toward its badge.
  const remindersDue = reminders.filter(r =>
    r.owner_id === teamMemberId && ['overdue', 'today'].includes(reminderGroup(r))).length;

  // Each tab's count: the number, what it means, and its tone (CountBadge).
  // The bell counts unread Updates only: Needs you is the AI entry's badge.
  // The Inbox takes the tone of its most pressing thread.
  const myTasksCount = radarCount + remindersDue;
  const bellCount = unreadNotifications;
  const bellRef = useRef<HTMLButtonElement>(null);
  const bell = useBell();
  const financeEntry = financeViews(access).entry;

  // <name> only (Settings > Workspace > Projects): no Projects entry; the
  // home project's tabs stand in its place, each opening its tab, the one
  // open lit. The same tabs as the page (useProjectViews), so a tab whose
  // module or permission is off is gone here too; Billing never shows.
  const homeProject = homeOnly ? getProject(homeOnly.id) : undefined;
  const homeViews = useProjectViews(homeProject);
  const homeExperience = useProjectExperience(homeProject?.id ?? null);
  const homeLanding = homeProject && homeExperience.data ? resolveExperience(homeExperience.data, homeProject.created_at).landing : 'overview';
  const homeTarget = projectDestination(searchParams, homeLanding);
  const homeActive = homeProject ? activeHomeNavTab(pathname, homeTarget, homeProject.id, homeViews.layout, homeViews.customTabs) : null;
  const homeEntries: NavEntry[] = homeProject ? homeNavTabs(homeProject.id, homeViews.layout, true).map(({ tab, href }) => ({
    href,
    icon: homeTabIcon(tab, homeViews.customTabs),
    label: homeViews.tabLabel(tab),
    active: homeActive === tab,
  })) : [];
  const projectsEntries: NavEntry[] = homeOnly
    ? homeEntries
    : hasPermission(access, 'projects.read') || hasPermission(access, 'projects.read_all')
      // No unread count: news about your tasks shows on their cards and the board's banner.
      ? [{ href: '/projects', icon: FolderKanban, label: 'Projects' }] : [];

  const coreNavItems: NavEntry[] = [
    { href: '/dashboard', icon: LayoutDashboard, label: 'Dashboard' },
    { href: '/my-tasks', icon: ListTodo, label: 'My Tasks',
      count: { value: myTasksCount, label: `${myTasksCount} ${myTasksCount === 1 ? 'thing needs' : 'things need'} you`, tone: 'brand' } },
    ...(canReadInbox ? [{ href: '/inbox', icon: Inbox, label: 'Inbox', count: inboxCount(inboxAttention) }] : []),
    ...projectsEntries,
    ...(hasPermission(access, 'leads.read') || hasPermission(access, 'leads.read_all') || hasPermission(access, 'leads.manage')
      ? [{ href: '/leads', icon: Target, label: 'Leads' }] : []),
    ...(hasPermission(access, 'contacts.read') || hasPermission(access, 'contacts.read_all')
      ? [{ href: '/contacts', icon: UserCircle, label: 'Contacts' }] : []),
    // A guest (a client) meets the people on their projects in each project's Overview, never the team.
    ...(access?.role !== 'guest' && (hasPermission(access, 'team.read') || hasPermission(access, 'team.manage'))
      ? [{ href: '/team', icon: Users, label: 'Team' }] : []),
    // Named for what the page holds (financeViews, shared with the page):
    // Finances with a money view, Time & pay for the timesheet with your pay, My earnings for pay alone, Time for the
    // timesheet alone (its own page at /time when no money module is on).
    ...(financeEntry ? [{ href: financeEntry.href, icon: FINANCE_ENTRY_ICONS[financeEntry.kind], label: financeEntry.label }] : []),
    ...(aiEntry ? [aiEntry] : []),
    // The bell: unread Updates about this person's work and team, each once
    // (a notice announcing a Needs you item is never counted; agents' own
    // notices are the AI home's for someone with it).
    { href: '/notifications', icon: Bell, label: 'Notifications',
      // The same tone as every other count (My Tasks, AI): one look.
      count: { value: bellCount, label: bellCountLabel(unreadNotifications), tone: 'brand' } },
  ];
  // The install's entries (src/custom), after the core ones or the entry each names.
  const navItems = placeNavItems<NavEntry>(coreNavItems, customNavItems);

  const closeSidebar = () => setIsOpen(false);
  // Quick search, right under Notifications: the same dialog as Ctrl K / Cmd K,
  // for mouse and phone. Settings > Workspace > Sidebar can hide it; the
  // shortcut works either way (QuickSearch listens for it on its own).
  const showSearch = brand.sidebarSearch;
  const searchEntry = (
    <button
      key="quick-search"
      type="button"
      onClick={() => { closeSidebar(); openQuickSearch(); }}
      aria-haspopup="dialog"
      aria-keyshortcuts="Control+K Meta+K"
      className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 text-zinc-400 hover:bg-white/5 hover:text-zinc-200"
    >
      <span className="relative flex-shrink-0 leading-none">
        <Search size={18} aria-hidden="true" />
      </span>
      <span className="text-sm font-medium flex-1 text-left">Search</span>
    </button>
  );

  const renderEntry = (item: NavEntry) => {
    const isActive = item.active ?? navActive(pathname, item.href);

    // Projects as a menu folds the active projects under it.
    if (item.href === '/projects' && projectsAsMenu) {
      const onProjectsIndex = pathname === '/projects';
      // A short list of active projects is the whole picture. The
      // index link shows from four projects, whenever the menu hides
      // some (completed or archived), and with no active project, so
      // the menu never opens empty. New projects start on the
      // Projects page or the Dashboard.
      const showAllProjects = projects.length > 3
        || projects.length > activeProjects.length
        || (!loading && activeProjects.length === 0);
      return (
        <div key={item.href}>
          <button
            type="button"
            onClick={() => setProjectsOpen(!projectsOpen)}
            aria-expanded={projectsOpen}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${
              isActive
                ? 'bg-brand-500/15 text-brand-300 glow-brand-soft'
                : 'text-zinc-400 hover:bg-white/5 hover:text-zinc-200'
            }`}
          >
            <span className="relative flex-shrink-0 leading-none">
              <item.icon size={18} aria-hidden="true" />
              {item.count && <CountBadge {...badgeProps(item.count)} placement="icon" />}
            </span>
            <span className="text-sm font-medium flex-1 text-left">{item.label}</span>
            <ChevronDown
              size={14}
              className={`flex-shrink-0 transition-transform ${projectsOpen ? '' : '-rotate-90'}`}
              aria-hidden="true"
            />
          </button>
          {projectsOpen && (
            /* The same rail as Agent's: one hairline under the parent
               icon, labels meeting the parent label. */
            <div className="relative ml-[20.5px] mt-0.5 mb-1 animate-slideDown">
              <span className="absolute left-0 top-1 bottom-1 w-px bg-white/[0.08]" aria-hidden="true" />
              {loading && activeProjects.length === 0 && [1, 2, 3].map((i) => (
                <div key={i} className="flex items-center gap-2 pl-[21.5px] pr-3 py-2" aria-hidden="true">
                  <div className="w-1.5 h-1.5 rounded-full bg-white/10 animate-pulse" />
                  <div className="h-3.5 rounded bg-white/10 animate-pulse" style={{ width: `${50 + i * 15}px` }} />
                </div>
              ))}
              {activeProjects.map((project) => {
                const href = `/projects/${project.id}`;
                const current = pathname === href || pathname.startsWith(`${href}/`);
                return (
                  <Link
                    key={project.id}
                    href={href}
                    onClick={closeSidebar}
                    onMouseEnter={() => warmProject(project.id)}
                    onFocus={() => warmProject(project.id)}
                    aria-current={current ? 'page' : undefined}
                    className={`relative flex items-center pl-[21.5px] pr-3 py-1.5 rounded-md text-sm font-medium transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 gap-2 ${current ? 'text-brand-300' : 'text-zinc-500 hover:text-zinc-200'}`}
                  >
                    {current && <span className="absolute -left-[0.5px] top-1/2 -translate-y-1/2 h-4 w-[2px] rounded-full bg-brand-400" aria-hidden="true" />}
                    {/* No color picked: the brand color, so every name lines up. */}
                    <span className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ backgroundColor: project.color || 'var(--color-brand-500)' }} aria-hidden="true" />
                    <span className="truncate flex-1 min-w-0">{project.name}</span>
                    {myRunningProjectIds.has(project.id) && (
                      <Tooltip content="Time tracker is active" position="right">
                        <LivePulse label="Time tracker is active for this project" />
                      </Tooltip>
                    )}
                  </Link>
                );
              })}
              {/* Last, after the projects it leads beyond. */}
              {showAllProjects && <Link
                href="/projects"
                onClick={closeSidebar}
                aria-current={onProjectsIndex ? 'page' : undefined}
                className={`relative flex items-center pl-[21.5px] pr-3 py-1.5 rounded-md text-sm font-medium transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${onProjectsIndex ? 'text-brand-300' : 'text-zinc-500 hover:text-zinc-200'}`}
              >
                {onProjectsIndex && <span className="absolute -left-[0.5px] top-1/2 -translate-y-1/2 h-4 w-[2px] rounded-full bg-brand-400" aria-hidden="true" />}
                All projects
              </Link>}
            </div>
          )}
        </div>
      );
    }
    // The bell opens its popover (a sheet on phones); See all inside it opens the page.
    if (item.href === '/notifications') {
      return (
        <button
          key={item.href}
          ref={bellRef}
          type="button"
          onClick={() => {
            // On phones the sheet replaces the open drawer.
            if (window.matchMedia('(max-width: 639px)').matches) closeSidebar();
            bell.toggle();
          }}
          aria-haspopup="dialog"
          aria-expanded={bell.open}
          className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${
            isActive || bell.open
              ? 'bg-brand-500/15 text-brand-300 glow-brand-soft'
              : 'text-zinc-400 hover:bg-white/5 hover:text-zinc-200'
          }`}
        >
          <span className="relative flex-shrink-0 leading-none">
            <item.icon size={18} aria-hidden="true" />
            {item.count && <CountBadge {...badgeProps(item.count)} placement="icon" />}
          </span>
          <span className="text-sm font-medium flex-1 text-left">{item.label}</span>
        </button>
      );
    }
    return (
      <Link
        key={item.href}
        href={item.href}
        onClick={closeSidebar}
        {...warmTab(item.href)}
        aria-current={isActive ? 'page' : undefined}
        className={`flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${
          isActive
            ? 'bg-brand-500/15 text-brand-300 glow-brand-soft'
            : 'text-zinc-400 hover:bg-white/5 hover:text-zinc-200'
        }`}
      >
        <span className="relative flex-shrink-0 leading-none">
          <item.icon size={18} aria-hidden="true" />
          {item.count && <CountBadge {...badgeProps(item.count)} placement="icon" />}
        </span>
        <span className="text-sm font-medium flex-1">{item.label}</span>
      </Link>
    );
  };

  return (
    <>
      {/* Overlay */}
      {isOpen && (
        <div
          className="lg:hidden fixed inset-0 bg-black/50 z-(--z-nav)"
          onClick={closeSidebar}
        />
      )}

      {/* Sidebar — always dark chrome, even in light mode (data-theme="dark" re-asserts
          the dark neutral tokens for this subtree). */}
      <aside
        data-theme="dark"
        className={`
        fixed inset-y-0 left-0 app-sidebar glass-sidebar flex flex-col z-(--z-nav)
        transform duration-200 ease-out lg:translate-x-0
        ${isOpen ? 'translate-x-0 transition-transform' : '-translate-x-full invisible transition-[transform,translate,visibility] lg:visible'}
      `}>
        {/* Logo — pinned to h-16 so its bottom border aligns with the header's */}
        <div className="flex items-center justify-between h-16 px-5 border-b border-white/[0.06]">
          <Link href="/dashboard" className="flex flex-col" onClick={closeSidebar}>
            <Logo variant="dark" className="h-9 w-full flex items-center text-lg text-white" invert={brand.invertLogoInSidebar} />
            {/* With no logo the name already stands in its place. */}
            {brand.showNameUnderLogo && brand.logos.dark && (
              <span className="text-white font-semibold text-[11px] tracking-[0.2em] uppercase w-full text-center">{brand.name}</span>
            )}
          </Link>
          <button
            ref={closeButton}
            aria-label="Close menu"
            onClick={closeSidebar}
            className="lg:hidden p-1 text-zinc-400 hover:text-white"
          >
            <X size={20} />
          </button>
        </div>

        {/* Main nav */}
        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto sidebar-scroll">
          {navItems.map((item) => item.href === '/notifications' && showSearch
            ? [renderEntry(item), searchEntry]
            : renderEntry(item))}

          {/* Active projects section (Settings > Workspace > Sidebar), with either Projects style */}
          {showActiveProjects && !homeOnly && (loading || projects.length > 0) && (
          <div className="pt-4">
            <div className="flex items-center justify-between px-3 mb-2">
              <GroupLabel className="">Active projects</GroupLabel>
              {hasPermission(access, 'projects.manage') && (
                <Link
                  href="/projects?new=true"
                  aria-label="New project"
                  onClick={closeSidebar}
                  className="p-1 rounded text-zinc-500 hover:text-zinc-300 hover:bg-white/5 transition-colors"
                >
                  <Plus size={14} />
                </Link>
              )}
            </div>

            <div className="space-y-0.5">
              {loading && projects.length === 0 ? (
                <>
                  {[1, 2, 3].map((i) => (
                    <div key={i} className="flex items-center gap-2.5 px-3 py-2">
                      <div className="w-2 h-2 rounded-full bg-white/10 animate-pulse" />
                      <div className="h-4 rounded bg-white/10 animate-pulse" style={{ width: `${60 + i * 15}px` }} />
                    </div>
                  ))}
                </>
              ) : (
                <>
                  {activeProjects.slice(0, 5).map((project) => {
                    const isClockedIn = myRunningProjectIds.has(project.id);
                    return (
                      <Link
                        key={project.id}
                        href={`/projects/${project.id}`}
                        onClick={closeSidebar}
                        onMouseEnter={() => warmProject(project.id)}
                        onFocus={() => warmProject(project.id)}
                        className={`flex items-center gap-2.5 px-3 py-2 rounded-lg transition-all duration-150 ${
                          pathname === `/projects/${project.id}`
                            ? 'bg-white/10 text-white'
                            : 'text-zinc-400 hover:bg-white/5 hover:text-zinc-200'
                        }`}
                      >
                        <div
                          className="w-2 h-2 rounded-full flex-shrink-0"
                          style={{ backgroundColor: project.color || 'var(--color-brand-500)' }}
                          aria-hidden="true"
                        />
                        <span className="text-sm truncate flex-1 min-w-0">{project.name}</span>
                        {isClockedIn && (
                          <Tooltip content="Time tracker is active" position="right">
                            <LivePulse label="Time tracker is active for this project" />
                          </Tooltip>
                        )}
                      </Link>
                    );
                  })}

                  {activeProjects.length > 5 && (
                    <Link
                      href="/projects"
                      onClick={closeSidebar}
                      className="flex items-center gap-2.5 px-3 py-2 text-sm text-zinc-500 hover:text-zinc-300 transition-colors"
                    >
                      <span>+{activeProjects.length - 5} more</span>
                    </Link>
                  )}
                </>
              )}
            </div>
          </div>
          )}
        </nav>

        {/* Until AI is set up: one dismissible nudge (lib/nav aiNudge). */}
        <AiNudgeCard hub={aiHub} onNavigate={closeSidebar} />

        {/* User section */}
        <div className="p-3 border-t border-white/5">
          {loading ? (
            <div className="flex items-center gap-3 px-2 py-2">
              <div className="w-8 h-8 rounded-full bg-white/10 animate-pulse flex-shrink-0" />
              <div className="flex-1 min-w-0 space-y-1.5">
                <div className="h-3.5 w-24 rounded bg-white/10 animate-pulse" />
                <div className="h-3 w-16 rounded bg-white/10 animate-pulse" />
              </div>
            </div>
          ) : (
            <div className="relative">
              <Link
                href="/settings/account"
                onClick={closeSidebar}
                className={`flex items-center gap-3 px-2 py-2 rounded-lg transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${
                  updateSignal ? 'pr-11' : ''
                } ${inSettings ? 'bg-brand-500/15 glow-brand-soft' : 'hover:bg-white/5'}`}
              >
                <Avatar name={displayName} src={currentMember?.avatar || undefined} size="sm" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-zinc-200 truncate">{displayName}</p>
                  <p className={`text-xs truncate capitalize ${inSettings ? 'text-brand-300' : 'text-zinc-500'}`}>{displayRole}</p>
                </div>
              </Link>
              {/* Owners: an update under way, waiting, stopped or out, one click from Settings > Updates. */}
              {updateSignal && (
                <div className="absolute right-1.5 top-1/2 -translate-y-1/2">
                  <Tooltip content={updateSignal.label} position="right">
                    <Link
                      href="/settings/updates"
                      onClick={closeSidebar}
                      className="flex h-8 w-8 items-center justify-center rounded-md transition-colors hover:bg-white/[0.06] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                    >
                      <UpdateIndicator signal={updateSignal} />
                    </Link>
                  </Tooltip>
                </div>
              )}
            </div>
          )}
          {!isEnvForcedDemo && (
            <button
              onClick={signOut}
              className="w-full flex items-center gap-3 px-2 py-2 mt-1 rounded-lg text-zinc-400 hover:bg-white/5 hover:text-zinc-200 transition-colors"
            >
              <LogOut size={16} />
              <span className="text-sm">Sign out</span>
            </button>
          )}
        </div>
      </aside>
      <div className="app-top-edge lg:hidden" aria-hidden="true" data-menu-open={isOpen ? '' : undefined} />
      <BellPopover anchorRef={bellRef} open={bell.open} onClose={bell.close} onNavigate={closeSidebar} />
    </>
  );
}

type NavCount = { value: number; label: string; tone: CountBadgeTone };

type NavEntry = {
  href: string; icon: typeof LayoutDashboard; label: string; count?: NavCount;
  /** Set when the path alone cannot tell (the home project's tabs share one path). */
  active?: boolean;
};

/** A home project tab's sidebar icon (lib/icons); an install's tab brings its own. */
const HOME_TAB_ICONS: Partial<Record<ProjectView, typeof LayoutDashboard>> = {
  overview: ICONS.project,
  tasks: ICONS.task,
  communication: ICONS.email,
  time: ICONS.time,
  files: ICONS.files,
  agents: ICONS.agent,
  settings: ICONS.settings,
};

function homeTabIcon(tab: ProjectView, custom: readonly { key: string; icon?: typeof LayoutDashboard }[]) {
  return HOME_TAB_ICONS[tab] ?? custom.find((t) => `x-${t.key}` === tab)?.icon ?? ICONS.project;
}

const NO_ATTENTION: InboxAttention = { total: 0, urgent: 0, decide: 0, reply: 0 };

const FINANCE_ENTRY_ICONS: Record<FinanceEntryKind, typeof LayoutDashboard> = {
  finances: DollarSign,
  earnings: Wallet,
  time: Clock,
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

const badgeProps = (count: NavCount) => ({ count: count.value, label: count.label, tone: count.tone });

/** The Inbox count: danger for something urgent, warning for a decision, neutral for replies only. */
function inboxCount(attention: InboxAttention): NavCount {
  const waiting = `${plural(attention.total, 'thread')} waiting on you`;
  if (attention.urgent > 0) return { value: attention.total, label: `${waiting}, ${attention.urgent} urgent`, tone: 'danger' };
  if (attention.decide > 0) return { value: attention.total, label: `${waiting}, ${attention.decide} to decide`, tone: 'warning' };
  return { value: attention.total, label: `${plural(attention.total, 'thread')} waiting for your reply`, tone: 'neutral' };
}
