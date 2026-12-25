'use client';

import { CardActions } from '@/components/ui/Card';
import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import Link from 'next/link';
import { ChevronRight, List, Network, Search, Users, Workflow } from 'lucide-react';
import { PHONE_QUERY, useMedia } from '@/lib/use-media';
import { useRemembered } from '@/lib/use-remembered';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { agentsListRead, agentTreeRead, runningAgentRunsRead, useAgentWarmer } from '@/lib/reads';
import { agentPageHref, orgChartRows, orgChartSplit, orgChartView, orgPresence, runsOnItsOwn, type RosterView } from '@/lib/ai-home';
import { useApp } from '@/lib/store';
import { STATE_PRESENCE } from '@/lib/agent-state';
import { splitRetired } from '@/lib/agent-retire-ui';
import type { AgentTreeNode } from '@/lib/api/agent-hierarchy';
import { useAgentPresence } from '@/lib/use-agent-presence';
import { useAgentTroubles } from '@/lib/use-agent-troubles';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { Button } from '@/components/ui/Button';
import { CompanyAgentsCard } from './company/CompanyAgentsCard';
import { Bone, Skeleton, SkeletonRows } from '@/components/ui/Skeleton';
import { CountBadge } from '@/components/ui/CountBadge';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterButton, FilterOption, FilterSection } from '@/components/ui/FilterButton';
import { GroupLabel } from '@/components/ui/GroupLabel';
import { Pill } from '@/components/ui/Pill';
import { ShowMore } from '@/components/ui/ShowMore';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { AgentCanvas } from './AgentCanvas';

/** Top-level branches shown at first; a branch always shows whole. */
const TOPS = 12;
/** A search box once the chart is this long. */
const SEARCH_FROM = 12;
/** Each level steps in this far (px), so a team reads under its orchestrator. */
const INDENT = 28;

/**
 * The company org chart: every company agent, orchestrators first with the
 * agents they direct under them (any depth), agents without one at the top.
 * Each row: face with presence, name, what it does in a few words, what it is
 * doing now ("3 working now" when its runs say so), who can use it, and who
 * it directs. Personal assistants have their own card above the chart. Rows open the agent's page. Built for a hundred: whole branches
 * page through "Show more", and a search keeps a match with its orchestrators.
 * Suspended agents wait in one collapsed row at the end ("Suspended agents
 * (4)"), unless one still heads an active team; a search still finds them.
 * Retired agents are left out, search included, until "Show retired" (the
 * filter, shown once there is one) lists them on their own at the end.
 * While every agent is paused each row reads Paused, as the banner says; with
 * no AI server connected for company agents, a quiet agent reads "Not
 * running: no AI server" instead of Idle (aiHomeState), with "Set up AI
 * server" beside it for who can fix that (`serverFixHref`, Owners).
 */
export function AgentOrgChart({ memberId, guide, onHire, agentsPaused = false, agentServerConnected = null, serverFixHref, emptyNote }: {
  memberId: string;
  guide: ReactNode;
  onHire?: () => void;
  /** Where to set up the AI server, for someone who can (an Owner): the fix beside "Not running: no AI server". */
  serverFixHref?: string;
  /** What the empty chart says to someone who cannot hire: who sets up company AI. */
  emptyNote?: string;
  agentsPaused?: boolean;
  /** Whether any AI server runs company agents: null while unknown (not an Owner, or the demo). */
  agentServerConnected?: boolean | null;
}) {
  const { isDemoMode } = useDemo();
  const phone = useMedia(PHONE_QUERY);
  const [preferred, setPreferred] = useRemembered<RosterView | null>(`pm:agents-view:${memberId}`, null,
    (v): v is RosterView => v === 'canvas' || v === 'list');
  const tree = useRead(agentTreeRead(isDemoMode));
  const running = useRead(runningAgentRunsRead(isDemoMode));
  const { signals } = useAgentPresence();
  const troubleOf = useAgentTroubles();
  // Only an absent server needs the external-template exception. The normal
  // directory doesn't need assignments, project membership or owners.
  const list = useRead(agentServerConnected === false ? agentsListRead(isDemoMode) : null);
  const external = useMemo(() => new Set(list.data?.filter((a) => a.template_key === 'external-agent').map((a) => a.id)), [list.data]);
  const warmAgent = useAgentWarmer();
  const { apiKeys } = useApp();
  // Agents whose own key has been used: they run somewhere of their own.
  const usedKeyOwners = useMemo(() => new Set(apiKeys.filter((k) => k.last_used_at && !k.revoked_at && k.team_member_id).map((k) => k.team_member_id!)), [apiKeys]);
  const [tops, setTops] = useState(TOPS);
  const [q, setQ] = useState('');
  const [showSuspended, setShowSuspended] = useState(false);
  const [showRetired, setShowRetired] = useState(false);

  const everyNode = useMemo(() => tree.data?.agents ?? [], [tree.data]);
  // Retired agents leave the chart (a retired one directs nobody); "Show retired" lists them at the end.
  const { current: nodes, retired } = useMemo(() => splitRetired(everyNode), [everyNode]);
  const roster = useMemo(() => new Map(signals.map((e) => [e.agent.id, e])), [signals]);
  const runsBy = useMemo(() => {
    const counts = new Map<string, number>();
    for (const run of running.data?.runs ?? []) if (run.status === 'running') counts.set(run.agent_id, (counts.get(run.agent_id) ?? 0) + 1);
    return counts;
  }, [running.data]);
  const names = useMemo(() => new Map(everyNode.map((n) => [n.id, n.name])), [everyNode]);

  const needle = q.trim().toLowerCase();
  // Suspended agents wait in one collapsed row at the end; a search still finds them.
  const { chart, suspended } = useMemo(() => orgChartSplit(nodes), [nodes]);
  const canvas = orgChartView(chart.length, preferred, phone) === 'canvas';
  const { rows, tops: topCount, shownRetired } = useMemo(() => {
    const match = (n: AgentTreeNode) => `${n.name} ${n.title ?? ''}`.toLowerCase().includes(needle);
    return {
      ...orgChartRows(needle ? nodes : chart, {
        topShown: needle || canvas ? undefined : tops,
        match: needle ? match : undefined,
      }),
      shownRetired: showRetired ? retired.filter(match) : [],
    };
  }, [nodes, chart, tops, needle, canvas, retired, showRetired]);
  const shownTops = rows.filter((n) => n.depth === 0).length;
  const layoutKey = useMemo(() => JSON.stringify([!!needle, ...rows.map((node) => [node.id, node.orchestrator_id])]), [rows, needle]);

  const searchBox = (!!q || nodes.length + (showRetired ? retired.length : 0) >= SEARCH_FROM) && (
    <div className="w-full min-w-0 max-w-full sm:w-56">
      <TextInput type="search" aria-label="Search agents" placeholder="Search agents" value={q} onChange={setQ} leftIcon={Search} clearable />
    </div>
  );
  const retiredFilter = retired.length > 0 && (
    <FilterButton size="sm" fillOnPhone focusPanel activeCount={showRetired ? 1 : 0} onClear={() => setShowRetired(false)} width={260}>
      <FilterSection label="Retired agents">
        <FilterOption selected={showRetired} onToggle={() => setShowRetired(!showRetired)}>Show retired ({retired.length})</FilterOption>
      </FilterSection>
    </FilterButton>
  );
  const waiting = !tree.data && !tree.failed;
  const controls = (waiting || guide || chart.length > 0 || searchBox || retiredFilter) && (
    <>
      <CardActions>
        {guide}
        {waiting && <>
          {!guide && <Bone className="h-9 rounded-lg sm:w-20" />}
          <Bone className="h-9 rounded-lg sm:w-22" />
          <Bone className="h-9 rounded-lg sm:w-18" />
        </>}
        {chart.length > 0 && (
          <Button size="sm" variant="secondary" className="sm:min-w-22 sm:shrink-0" icon={canvas ? <List size={15} aria-hidden="true" /> : <Workflow size={15} aria-hidden="true" />}
            onClick={() => setPreferred(canvas ? 'list' : 'canvas')}>
            <span><span className="sr-only">Switch to </span>{canvas ? 'Table' : 'Canvas'}</span>
          </Button>
        )}
        {retiredFilter}
      </CardActions>
      {searchBox}
    </>
  );
  const retiredRows = shownRetired.length > 0 && (
    <div className="border-t border-white/[0.06]">
      <GroupLabel as="h3" id="org-chart-retired" className="px-4 pb-1 pt-3 lg:px-5">Retired agents ({shownRetired.length})</GroupLabel>
      <ul aria-labelledby="org-chart-retired" className="divide-y divide-white/[0.06]">
        {shownRetired.map((node) => renderRow(node, 0))}
      </ul>
    </div>
  );

  let body;
  if (tree.failed && !tree.data) {
    body = <EmptyState variant="error" compact title="Could not load your agents" description="Check your connection and try again." onRetry={tree.reload} />;
  } else if (!tree.data) {
    body = canvas ? (
      <Skeleton label="Loading agent org chart" className="flex min-h-56 flex-1 flex-col items-center justify-center border-t border-white/[0.06] bg-surface/50">
        <Bone className="h-14 w-32 rounded-xl" />
        <div className="h-4 border-l border-white/[0.08]" />
        <div className="h-4 w-32 border-x border-t border-white/[0.08]" />
        <div className="flex gap-4">
          <Bone className="h-14 w-28 rounded-xl" />
          <Bone className="h-14 w-28 rounded-xl" />
        </div>
      </Skeleton>
    ) : <SkeletonRows label="Loading agents" leading="avatar" action className="border-t border-white/[0.06]" />;
  } else if (needle && rows.length === 0 && !retiredRows) {
    body = <EmptyState variant="filtered" compact title="No agent matches" description={`Nothing named "${q.trim()}".`} onClearFilters={() => setQ('')} />;
  } else if (nodes.length === 0 && retiredRows) {
    body = retiredRows;
  } else if (nodes.length === 0) {
    body = (
      <EmptyState compact icon={<Network />} title="No company agents yet"
        description={agentsPaused
          ? 'Every agent is paused, so a new one starts paused too. Resume from the banner when you are ready.'
          : serverFixHref && agentServerConnected === false ? 'Set up AI before creating your first company agent.'
          : !onHire && emptyNote ? emptyNote
          : 'Give an agent a job and choose who can work with it.'}
        action={!agentsPaused && serverFixHref && agentServerConnected === false
          ? <Button size="sm" href={serverFixHref}>Open Setup</Button>
          : onHire ? <Button size="sm" onClick={onHire}>New agent</Button> : undefined} />
    );
  } else {
    body = (
      <>
        {canvas && rows.length > 0 ? (
          <AgentCanvas key={layoutKey} tree={layoutKey} member={memberId} nodes={rows} filtered={!!needle} renderAgent={renderAgent} />
        ) : (
          <ul className="divide-y divide-white/[0.06]">
            {rows.map((node) => renderRow(node))}
          </ul>
        )}
        {!needle && !canvas && <ShowMore shown={shownTops} total={topCount} step={TOPS} onMore={() => setTops(tops + TOPS)} noun="teams" className="border-t border-white/[0.06]" />}
        {!needle && suspended.length > 0 && (
          <div className="border-t border-white/[0.06]">
            <div className="px-4 py-2 lg:px-5">
              <Button size="sm" variant="ghost" aria-expanded={showSuspended} aria-controls="org-chart-suspended" onClick={() => setShowSuspended(!showSuspended)}
                icon={<ChevronRight size={14} aria-hidden="true" className={`transition-transform motion-reduce:transition-none ${showSuspended ? 'rotate-90' : ''}`} />}>
                Suspended agents ({suspended.length})
              </Button>
            </div>
            {showSuspended && (
              <ul id="org-chart-suspended" className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
                {suspended.map((node) => renderRow(node, 0))}
              </ul>
            )}
          </div>
        )}
        {retiredRows}
      </>
    );
  }

  function describe(node: AgentTreeNode) {
    const entry = roster.get(node.id);
    const runs = runsBy.get(node.id) ?? 0;
    // An agent the roster has not loaded reads from the chart's own status.
    const known = node.retired_at ? 'suspended' : entry?.presence ?? (node.status === 'suspended' ? 'suspended' : 'idle');
    // An agent that has shown it runs on its own (telemetry, health, its own key used, external) never waits on the AI server; unknown until the roster loads.
    const ownRuntime = entry ? runsOnItsOwn({ lastSeenAt: entry.trace.seenAt, hasHealth: !!entry.agentHealth, ownKeyUsed: usedKeyOwners.has(node.id), external: external.has(node.id) }) : undefined;
    const presence = node.retired_at ? { label: 'Retired', tone: 'neutral' as const, detail: null, noServer: false, state: 'paused' as const } : orgPresence(known, runs, { agentsPaused, agentServerConnected, runsOnItsOwn: ownRuntime, trouble: troubleOf(node.id) });
    // The face's dot is the pill's own state, so the two always agree.
    const dot = STATE_PRESENCE[presence.state];
    const reports = node.report_ids.map((id) => names.get(id)).filter(Boolean) as string[];
    // Not running for want of an AI server: the fix sits beside the row for who can make it.
    const fix = serverFixHref && presence.noServer;
    return { dot, presence, reports, fix, avatar: node.avatar_url };
  }

  function renderAgent(node: AgentTreeNode) {
    const { dot, presence, reports, fix, avatar } = describe(node);
    const manager = node.orchestrator_id && names.get(node.orchestrator_id);
    return (
      <>
        <Link data-agent-profile href={agentPageHref(node.id)} draggable={false} prefetch={false} {...warmAgent(node.id)}
          className="flex h-full flex-col justify-between rounded-xl px-4 py-3 focus:outline-none active:cursor-grabbing">
          <div className="flex min-w-0 items-center gap-3">
            <AgentAvatar id={node.id} name={node.name} src={avatar} tone={node.avatar_tone} presence={dot} label={presence.label} size="md" />
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-white">{node.name}</p>
              <p className="line-clamp-2 wrap-anywhere text-xs text-zinc-400">{node.title || (reports.length ? 'Orchestrator' : 'Company agent')}</p>
            </div>
          </div>
          <div className="flex min-w-0 items-center gap-1.5 text-xs text-zinc-400">
            <Users size={13} className="shrink-0" aria-hidden="true" /><span className="sr-only">Access</span>
            <span className="truncate">{node.audience_summary.words}</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <Pill tone={presence.tone} dot live={presence.state === 'working'}>{presence.label}</Pill>
            {presence.detail && <span className="min-w-0 flex-1 truncate text-xs text-zinc-400">{presence.detail}</span>}
            {!fix && reports.length > 0 && (
              <span className="inline-flex items-center gap-1 text-xs text-zinc-400">
                <Network size={13} aria-hidden="true" />{reports.length}<span className="sr-only"> reports, {reports.join(', ')}</span>
              </span>
            )}
          </div>
          {manager && <span className="sr-only">{node.reachable_directly ? 'Directed by' : 'Only through'} {manager}</span>}
          {node.ask_first && <span className="sr-only">Asks a manager first</span>}
        </Link>
        {fix && (
          <div data-chart-action className="absolute bottom-1.5 right-2">
            <Button size="sm" variant="ghost" href={serverFixHref} aria-label={`Set up the AI server so ${node.name} can run`}>Fix</Button>
          </div>
        )}
      </>
    );
  }

  function renderRow(node: AgentTreeNode, depth: number = node.depth) {
    const indent = `calc(${depth} * min(${INDENT}px, 5%))`;
    const { dot, presence, reports, fix, avatar } = describe(node);
    return (
      <li key={node.id} className="flex items-center">
        <Link
          href={agentPageHref(node.id)}
          prefetch={false}
          {...warmAgent(node.id)}
          className={`@container/row min-w-0 flex-1 py-3 pl-4 transition-colors hover:bg-white/[0.03] focus:outline-none focus-visible:bg-white/[0.04] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 lg:pl-5 ${fix ? 'pr-3' : 'pr-4 lg:pr-5'}`}
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 @2xl/row:grid @2xl/row:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_10rem] @2xl/row:gap-4">
            <div className="flex min-w-0 flex-1 basis-36 items-center gap-3" style={{ paddingLeft: indent }}>
              <AgentAvatar id={node.id} name={node.name} src={avatar} tone={node.avatar_tone} presence={dot} label={presence.label} size="sm" />
              <div className="min-w-0">
                <p className="wrap-anywhere text-sm font-medium text-white">{node.name}</p>
                {(node.title || reports.length > 0) && (
                  <p className="mt-0.5 wrap-anywhere text-xs text-zinc-400">
                    {[node.title, reports.length && node.title?.toLowerCase() !== 'orchestrator' ? 'Orchestrator' : null].filter(Boolean).join(' · ')}
                  </p>
                )}
              </div>
            </div>
            <div className="order-last min-w-0 basis-full wrap-anywhere pl-[calc(2.5rem+var(--agent-indent))] text-xs text-zinc-400 @2xl/row:order-none @2xl/row:pl-0"
              style={{ '--agent-indent': indent } as CSSProperties}>
              <p>Access · <span className="text-zinc-300">{node.audience_summary.words}</span></p>
              {reports.length > 0 && <p className="mt-0.5 truncate">Directs {reports.join(', ')}</p>}
              {node.depth > 0 && !node.reachable_directly && <p className="mt-0.5">Only through {names.get(node.orchestrator_id ?? '') ?? 'its orchestrator'}</p>}
              {node.ask_first && <p className="mt-0.5">Asks a manager first</p>}
            </div>
            <span className="flex flex-col items-end gap-1 justify-self-end">
              <Pill tone={presence.tone} dot live={presence.state === 'working'}>{presence.label}</Pill>
              {presence.detail && <span className="text-xs text-zinc-400">{presence.detail}</span>}
            </span>
          </div>
        </Link>
        {fix && (
          <div className="flex-shrink-0 pr-4 lg:pr-5">
            <Button size="sm" variant="secondary" href={serverFixHref} aria-label={`Set up the AI server so ${node.name} can run`}>
              <span className="sm:hidden">Fix</span><span className="hidden sm:inline">Set up AI server</span>
            </Button>
          </div>
        )}
      </li>
    );
  }

  return (
    <CompanyAgentsCard
      icon={<Network />}
      id="company-agents"
      mobileActionRow
      // The agents in the tree; the folded suspended ones count on their own row.
      afterTitle={tree.data && <CountBadge tone="neutral" showZero count={chart.length} label={`${chart.length} company agent${chart.length === 1 ? '' : 's'}`} />}
      action={controls}
    >
      {body}
    </CompanyAgentsCard>
  );
}
