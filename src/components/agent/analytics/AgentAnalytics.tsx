'use client';

import { useCallback, useMemo, useState, type SetStateAction } from 'react';
import { BarChart3, ChevronDown, Clock } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { canAccessProject, hasPermission, isModuleEnabled } from '@/lib/access-control';
import { useCustomAgentAnalyticsCards } from '@/lib/extensions/hooks';
import { useRead } from '@/lib/query-cache';
import { agentsListRead } from '@/lib/reads';
import type { AnalyticsScope } from '@/lib/agent-analytics-prefs';
import { useAnalyticsPrefs } from './warm-analytics';
import { roleLabel } from '@/lib/agents-ui';
import { canCompareMetric, periodBuckets, reportMetrics, usageDaysWithoutRuns, type Granularity } from '@/lib/agent-analytics-series';
import { toLocalDateKey } from '@/lib/date-utils';
import { formatMoney, formatNumber } from '@/lib/format';
import { appLocale } from '@/lib/region';
import { PRESET_OPTIONS, recentActivityStart, resolveRange, type RangePreset } from '@/lib/agent-range';
import { NO_RUN_FILTERS } from '@/lib/agents-tab';
import { demoRunFeedPage } from '@/lib/demo-agents-home';
import { computePipelineLatency } from '@/lib/agent-analytics';
import { computeTelemetryAnalytics } from '@/lib/agent-telemetry-analytics';
import { useAgentAnalyticsEvents, useTaskReopens } from '@/lib/use-agent-analytics-events';
import { useAnalyticsReads } from '@/lib/agent-analytics-reads';
import {
  METRIC_FORMAT, MIXED_LABEL, SUBSCRIPTION_LABEL, analyticsRunRows, arrangeTiles, buildAgentAnalytics, changeMetrics, costLabel, dailyTotals, groupOf,
  marginOf, median, metricValue, periodChange, previousRange, profitCaveat, rangeDays, reportCoverage, resolveSelectedMetric, runOutcomeLine, runRowFromFeed,
  runsListHref, scopeNotes, UNPRICED_LABEL, type BreakdownLabels, type Dimension, type MetricKey,
} from '@/lib/agent-analytics-model';
import { StatStrip } from '@/components/ui/StatStrip';
import { Button } from '@/components/ui/Button';
import { CardHeader } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Card, fmtCount, fmtDuration, fmtPct } from '@/components/agent/analytics/shared';
import { reportFilterAgents } from '@/lib/agent-report-filters';
import { AnalyticsFilters } from '@/components/agent/analytics/AnalyticsFilters';
import { AnalyticsChart, formatMetric } from '@/components/agent/analytics/AnalyticsChart';
import { AnalyticsBreakdown } from '@/components/agent/analytics/AnalyticsBreakdown';
import { QualityCard } from '@/components/agent/analytics/QualityCard';
import { ProviderPlans } from '@/components/agent/analytics/ProviderPlans';
import { useVisibleClock } from '@/lib/use-visible-clock';
import { profileTimeZone } from '@/lib/time-zone';

/**
 * The Agents page's Analytics tab: how the agents work, at a glance. One
 * Overview card: its header holds the filters (agents and projects, date
 * range) and its actions. Passive totals are followed by a metric picker
 * that drives the time series and the breakdown (DESIGN.md Rule 16). Group
 * by agent, project, model, role and label, and delivery quality. Work
 * leads; money shows only where agents bill. Every number comes from
 * agent-analytics-model, and Runs counts what Agents > Runs lists.
 *
 * An install adds its own cards below the breakdown through
 * agentAnalyticsCards (src/custom/index.ts); core renders none of its own
 * fleet-specific ones. Last, for Owners outside demo mode, the AI provider
 * plans the subscription estimate is made from (ProviderPlans).
 */

/** Each stat's name in plain words and the unit a count's chart axis shows. */
const TILE_META: Record<MetricKey, { label: string; unit: string }> = {
  revenue: { label: 'Revenue', unit: '' },
  profit: { label: 'Profit', unit: '' },
  runs: { label: 'Runs', unit: 'runs' },
  busy: { label: 'Time working', unit: '' },
  replies: { label: 'Chat replies', unit: '' },
  tasks: { label: 'Tasks done', unit: 'tasks' },
  prs: { label: 'PRs merged', unit: 'PRs' },
  tokens: { label: 'AI usage', unit: '' },
  cost: { label: 'AI cost', unit: '' },
  questions: { label: 'Questions', unit: 'questions' },
  incidents: { label: 'Incidents', unit: 'incidents' },
  reopened: { label: 'Reopened', unit: 'tasks' },
  blocked: { label: 'Blocked', unit: 'times' },
};

const NO_FLEET: never[] = [];

function dayLabel(key: string, gran: Granularity, todayKey: string, long = false): string {
  const [y, m, d] = key.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const thisYear = y === new Date().getFullYear();
  if (gran === 'month') return date.toLocaleDateString(appLocale(), { month: long ? 'long' : 'short', year: thisYear ? undefined : 'numeric' });
  if (!long && gran === 'day' && key === todayKey) return 'Today';
  const text = date.toLocaleDateString(appLocale(), { weekday: long && gran === 'day' ? 'short' : undefined, month: 'short', day: 'numeric', year: long && !thisYear ? 'numeric' : undefined });
  return long && gran === 'week' ? `Week of ${text}` : text;
}

export function AgentAnalytics({ prefsScope }: { prefsScope: AnalyticsScope }) {
  // Reporting stays whole in <name> only: every project and every task.
  const { agentActivity: recentActivity, timeEntries, team, projects, allTasks: tasks, taskSuggestions } = useApp();
  const { isDemoMode } = useDemo();
  const { access, teamMemberId } = useAuth();
  // What subscriptions cost, for the estimate: Owners only, and the demo has no database to save to.
  const editsPlans = access?.role === 'owner' && !isDemoMode;
  const me = team.find((m) => m.id === teamMemberId);
  const timezone = profileTimeZone(me);

  // A hidden tab can survive midnight. Keep the visible range aligned
  // with the date used to warm the report when someone comes back.
  const now = useVisibleClock(60_000);
  const todayKey = toLocalDateKey(new Date(now).toISOString(), timezone);

  // The range and filters come back on the next visit (this browser only).
  const [prefs, setPrefs] = useAnalyticsPrefs(prefsScope);
  const { preset, customStart, customEnd } = prefs;
  const selectedProjectIds = useMemo(() => new Set(prefs.projects), [prefs.projects]);
  const selectedAgentIds = useMemo(() => new Set(prefs.agents), [prefs.agents]);
  const setPreset = useCallback((next: RangePreset) => setPrefs((p) => ({ ...p, preset: next })), [setPrefs]);
  const setCustomStart = useCallback((next: string) => setPrefs((p) => ({ ...p, customStart: next })), [setPrefs]);
  const setCustomEnd = useCallback((next: string) => setPrefs((p) => ({ ...p, customEnd: next })), [setPrefs]);
  const setSelectedProjectIds = useCallback((next: SetStateAction<Set<string>>) => setPrefs((p) => {
    const resolved = typeof next === 'function' ? next(new Set(p.projects)) : next;
    return { ...p, projects: [...resolved] };
  }), [setPrefs]);
  const setSelectedAgentIds = useCallback((next: SetStateAction<Set<string>>) => setPrefs((p) => {
    const resolved = typeof next === 'function' ? next(new Set(p.agents)) : next;
    return { ...p, agents: [...resolved] };
  }), [setPrefs]);
  const [selectedLabels, setSelectedLabels] = useState<Set<string>>(() => new Set());
  const [picked, setPicked] = useState<MetricKey | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [comparePeriods, setComparePeriods] = useState(false);

  const agentList = useRead(agentsListRead(isDemoMode)).data;
  const roleById = useMemo(() => new Map((agentList ?? []).map((a) => [a.id, a.agent_role ? roleLabel(a.agent_role) : null])), [agentList]);

  const earliestDateKey = useMemo(() => preset === 'all' ? recentActivityStart(recentActivity, timezone) : null,
    [preset, recentActivity, timezone]);
  const range = useMemo(() => resolveRange(preset, customStart, customEnd, earliestDateKey, todayKey),
    [preset, customStart, customEnd, earliestDateKey, todayKey]);

  // ── Reads ─────────────────────────────────────────────────
  const events = useAgentAnalyticsEvents(range, { enabled: !isDemoMode });
  const projectFilterIds = useMemo(() => [...selectedProjectIds], [selectedProjectIds]);
  const reads = useAnalyticsReads(range, { enabled: !isDemoMode, timezone, projectIds: projectFilterIds });
  // Use the same authorized agents for the picker, derived task facts and
  // breakdown. Do not infer ownership from a redacted directory entry.
  const filterAgents = useMemo(() => {
    if (isDemoMode) return reportFilterAgents(team, team.filter(m => m.role === 'agent')
      .map(m => ({ agentId: m.id, personal: !!m.delegate_of, ownerName: null })));
    return reportFilterAgents(team, reads.runsFailed || (reads.loading && !reads.runStats) ? [] : reads.runStats?.roster);
  }, [isDemoMode, team, reads.loading, reads.runsFailed, reads.runStats]);
  const rosterById = useMemo(() => new Map(filterAgents.map(a => [a.id, a])), [filterAgents]);
  const roster = useMemo(() => team.filter(m => rosterById.has(m.id)), [team, rosterById]);
  const reopenQuery = useTaskReopens({ enabled: !isDemoMode });
  const activities = isDemoMode ? recentActivity : events.rows;
  const measuring = events.loading || reads.loading;
  // The run feed is the runs, so Runs here is what Agents > Runs lists: the
  // database's feed, or the demo's own. Only where no feed exists (not
  // migrated) are runs taken from turns, by its own rule. A failed read shows
  // no run figures at all rather than short ones.
  const runsAvailable = !reads.runsFailed && !(reads.runs?.unavailable && events.failed);
  const demoFeed = useMemo(() => (isDemoMode ? demoRunFeedPage(NO_RUN_FILTERS, null, 10_000).runs.map(runRowFromFeed) : null), [isDemoMode]);
  const runs = useMemo(() => analyticsRunRows({
    runsFailed: reads.runsFailed,
    serverSummed: !!reads.runStats,
    feedRows: demoFeed ?? (reads.runs && !reads.runs.unavailable ? reads.runs.rows : null),
    activities,
  }), [reads.runsFailed, reads.runStats, reads.runs, demoFeed, activities]);
  const truncated = events.truncated || !!reads.runs?.truncated || !!reads.questions?.truncated;

  const billingModuleOn = isModuleEnabled(access, 'billing');
  // The server's canReadRevenueInputs, mirrored: revenue needs billing.manage or finance.company.read.
  const canReadRevenue = hasPermission(access, 'billing.manage') || hasPermission(access, 'finance.company.read');
  const scope = scopeNotes({
    projectsReadAll: hasPermission(access, 'projects.read_all'),
    timeReadAll: hasPermission(access, 'time.read_all'),
    questionsScope: reads.questionStats?.scope ?? null,
  });
  const agents = useMemo(() => roster.map((m) => ({ id: m.id, name: m.name, role: roleById.get(m.id) ?? null })), [roster, roleById]);

  const model = useMemo(() => buildAgentAnalytics({
    range, timezone, now, agents, projects, runs, activities,
    questions: reads.questions?.rows ?? [],
    runStats: reads.runStats,
    questionStats: reads.questionStats,
    providerPlans: reads.providerPlans,
    tasks,
    reopens: isDemoMode ? [] : (reopenQuery.rows ?? []).map((r) => ({ taskId: r.task_id, projectId: r.project_id, reopenedAt: r.reopened_at })),
    timeEntries,
    billingModuleOn,
    canReadRevenue,
    runsAvailable,
    selectedAgentIds,
    selectedProjectIds,
    selectedLabels,
  }), [range, timezone, now, agents, projects, runs, activities, reads.questions, reads.runStats, reads.questionStats, reads.providerPlans, tasks, isDemoMode, reopenQuery.rows, timeEntries, billingModuleOn, canReadRevenue, runsAvailable, selectedAgentIds, selectedProjectIds, selectedLabels]);
  const caveat = profitCaveat(model.excludedNoProject, formatMoney);
  // Project rows exclude usage with no project too: under a filter it was
  // dropped; unfiltered it sits on the No project row.
  const projectRowsCaveat = useMemo(() => (selectedProjectIds.size > 0
    ? caveat
    : profitCaveat(groupOf(model.facts.filter((f) => f.projectId === null)).sums, formatMoney)), [selectedProjectIds, caveat, model.facts]);
  const customCards = useCustomAgentAnalyticsCards();

  const s = model.totals.sums;
  const underLabel = selectedLabels.size > 0;
  const reportTiles = useMemo(() => reportMetrics(model.tiles, underLabel), [model.tiles, underLabel]);
  const coverage = reportCoverage(reportTiles, events, reads);
  const { arranged, available, selected, hasData } = useMemo(() => {
    const arranged = arrangeTiles(coverage.tiles, { expanded, cap: 6 });
    const available = coverage.tiles.map(t => t.key);
    const withData = coverage.tiles.filter(t => t.hasData).map(t => t.key);
    return { arranged, available, selected: resolveSelectedMetric(available, picked, withData), hasData: withData.length > 0 };
  }, [coverage.tiles, expanded, picked]);
  const days = useMemo(() => rangeDays(range), [range]);

  // The last period, for change: only what the server sums (or the demo's
  // feed) measures as fully as this range; the event window does not reach back.
  const lastRange = useMemo(() => previousRange(range), [range]);
  const stale = events.refreshFailed || reads.refreshFailed;
  const compare = preset !== 'all' && !measuring && !stale && !coverage.incomplete && !truncated;
  const refreshing = events.revalidating || reads.revalidating;
  // Give the chosen dates priority. Only one prior aggregate powers the
  // selected chart. Other metrics can share it without another request.
  const compareSource = selected === 'questions' ? 'questions' : 'runs';
  const compareReady = selected && hasData && changeMetrics({
    runStats: !!reads.runStats, chats: !!reads.runStats?.chats, spend: !!reads.runStats?.spend,
    questionStats: !!reads.questionStats, feedRows: false,
  }).includes(selected);
  const lastReads = useAnalyticsReads(lastRange, {
    enabled: !isDemoMode && compare && !refreshing && !!compareReady, statsOnly: compareSource, timezone, projectIds: projectFilterIds,
  });
  const priorFailed = lastReads.runsFailed || lastReads.questionsFailed || lastReads.refreshFailed;
  const comparable = useMemo(() => (compare && !priorFailed ? changeMetrics({
    runStats: !!reads.runStats && !!lastReads.runStats && !reads.runsFailed && !lastReads.runsFailed,
    chats: !!reads.runStats?.chats && !!lastReads.runStats?.chats,
    spend: !!reads.runStats?.spend && !!lastReads.runStats?.spend,
    questionStats: !!reads.questionStats && reads.questionStats.scope === lastReads.questionStats?.scope
      && !reads.questionsFailed && !lastReads.questionsFailed,
    feedRows: !!demoFeed,
  }).filter(key => !selectedLabels.size || key === 'tokens' || key === 'cost') : []),
  [compare, priorFailed, reads.runStats, lastReads.runStats, reads.runsFailed, lastReads.runsFailed, reads.questionStats, lastReads.questionStats,
    reads.questionsFailed, lastReads.questionsFailed, demoFeed, selectedLabels]);
  const lastModel = useMemo(() => (comparable.length === 0 ? null : buildAgentAnalytics({
    range: lastRange, timezone, now, agents, projects,
    runs: demoFeed ?? [],
    activities: [],
    questions: [],
    runStats: lastReads.runStats,
    questionStats: lastReads.questionStats,
    tasks: [],
    reopens: [],
    timeEntries: [],
    billingModuleOn,
    canReadRevenue,
    runsAvailable,
    selectedAgentIds,
    selectedProjectIds,
    selectedLabels,
  })), [comparable.length, lastRange, timezone, now, agents, projects, demoFeed, lastReads.runStats, lastReads.questionStats, billingModuleOn, canReadRevenue, runsAvailable, selectedAgentIds, selectedProjectIds, selectedLabels]);

  // ── Tiles ─────────────────────────────────────────────────
  // A provider plan's cost: an estimate, said as one, never inside model cost.
  const subscriptionLine = model.subscription
    ? `${SUBSCRIPTION_LABEL} ${formatMoney(model.subscription.monthlyUsd)}/month, about ${formatMoney(model.subscription.estimateUsd)} here (estimate)`
    : null;
  // Money and counts stay plain ink (Rule 16): color is only for change with a meaning.
  const tileView = (key: MetricKey): { value: string | null; empty?: string; context?: string } => {
    const cost = costLabel(s);
    switch (key) {
      case 'revenue': return {
        value: formatMoney(s.revenue),
        context: [
          `${formatNumber(s.billableHours, { maximumFractionDigits: 1 })} hrs approved`,
          s.pendingRevenue > 0.005 ? `${formatMoney(s.pendingRevenue)} pending` : null,
          scope.revenue,
        ].filter(Boolean).join(' · '),
      };
      case 'profit': {
        const profit = s.revenue - s.costUsd;
        const margin = marginOf(s);
        const unpriced = cost.kind === 'partial' || cost.kind === 'unpriced';
        return {
          value: formatMoney(profit),
          context: [
            margin !== null ? `${fmtPct(margin)} margin` : 'Revenue minus model cost',
            caveat,
            unpriced ? 'unpriced usage not in cost' : null,
          ].filter(Boolean).join(' · '),
        };
      }
      case 'runs': return { value: formatNumber(s.run), context: runOutcomeLine(s) };
      case 'replies': return {
        value: formatNumber(s.replies),
        context: 'Direct replies sent to people. Scheduled notices are excluded.',
      };
      case 'busy': return {
        value: s.busyMs > 0 ? fmtDuration(s.busyMs) : null,
        empty: 'Unrecorded',
        context: s.busyMs > 0 ? 'Overlapping time counts once per agent.' : undefined,
      };
      case 'tasks': return { value: formatNumber(s.taskDone), context: scope.tasks ?? 'Completed by agents' };
      case 'prs': return {
        value: formatNumber(s.prMerged),
        context: [`${formatNumber(s.prOpened)} opened`, `${formatNumber(s.review)} reviews`].join(' · '),
      };
      case 'tokens': return {
        value: fmtCount(s.tokensIn + s.tokensOut),
        context: [
          `tokens: ${fmtCount(s.tokensIn)} sent, ${fmtCount(s.tokensOut)} back${s.tokensCached > 0 ? `, ${fmtCount(s.tokensCached)} cached` : ''}`,
          s.runsNoTokens > 0 ? `Runs that report no tokens: ${formatNumber(s.runsNoTokens)}` : null,
        ].filter(Boolean).join(' · '),
      };
      case 'cost': {
        const withPlan = (context: string) => [context, subscriptionLine].filter(Boolean).join(' · ');
        if (cost.kind === 'unpriced') return { value: null, empty: 'Unpriced', context: withPlan(UNPRICED_LABEL) };
        if (cost.kind === 'none') return { value: null, empty: 'None', context: withPlan('No usage in range') };
        return {
          value: formatMoney(cost.usd),
          context: withPlan(cost.kind === 'partial' ? 'Plus unpriced usage' : cost.kind === 'mixed' ? `Hourly sums, ${MIXED_LABEL}` : 'Priced by the provider'),
        };
      }
      case 'questions': {
        const answer = median(model.totals.samples.answerMs);
        return {
          value: formatNumber(s.question + s.approval),
          context: [
            s.approval > 0 ? `${formatNumber(s.approval)} ${s.approval === 1 ? 'approval' : 'approvals'}` : null,
            answer !== null ? `answered in ${fmtDuration(answer)}` : null,
            scope.questions,
          ].filter(Boolean).join(' · '),
        };
      }
      case 'incidents': return { value: formatNumber(s.incident), context: 'Repeats counted once' };
      case 'reopened': return {
        value: formatNumber(s.reopen),
        context: s.taskDone > 0 ? `${fmtPct(s.reopen / s.taskDone)} of tasks done` : 'Tasks moved out of done',
      };
      case 'blocked': {
        const resume = median(model.totals.samples.resumeMs);
        return { value: formatNumber(s.blocked), context: resume !== null ? `resumed in ${fmtDuration(resume)}` : 'Repeats counted once' };
      }
    }
  };

  // Compute the current series once. A change of metric or expansion of the totals
  // only selects an array. The prior series is needed only with comparison on.
  const gran: Granularity = days.length <= 90 ? 'day' : days.length <= 365 ? 'week' : 'month';
  const daily = useMemo(() => measuring ? null : dailyTotals(model.facts, reportTiles.map(t => t.key), days),
    [measuring, model.facts, reportTiles, days]);
  const partial = coverage.incomplete || truncated;
  const usageOnlyDays = usageDaysWithoutRuns(daily, partial);
  const unmatched = useMemo(() => {
    if (measuring || partial || !hasData || selectedAgentIds.size < 2) return [];
    const represented = new Set(model.facts.map(fact => fact.agentId));
    return filterAgents.filter(agent => selectedAgentIds.has(agent.id) && !represented.has(agent.id));
  }, [measuring, partial, hasData, selectedAgentIds, model.facts, filterAgents]);
  const canCompare = !measuring && selected && canCompareMetric(selected, comparable, s, lastModel?.totals.sums);
  const showPrevious = !!canCompare && comparePeriods;
  const previous = useMemo(() => {
    if (!showPrevious || !lastModel || !selected) return undefined;
    const priorDays = rangeDays(lastRange);
    const values = dailyTotals(lastModel.facts, [selected], priorDays).get(selected);
    return values && { days: priorDays, values };
  }, [showPrevious, lastModel, lastRange, selected]);
  const points = useMemo(() => {
    const values = selected && daily?.get(selected);
    if (!values) return [];
    const unpriced = selected === 'cost' ? new Set(model.facts.filter(f => f.kind === 'unpricedTokens' && f.value > 0).map(f => f.dateKey)) : undefined;
    const periodLabel = (start: string, end: string) => start === end ? dayLabel(start, 'day', '', true)
      : [start, end].map(day => dayLabel(day, 'day', '', true)).join(' – ');
    return periodBuckets(gran, days, values, previous, unpriced).map(p => ({
      label: dayLabel(p.start, gran, todayKey),
      title: periodLabel(p.start, p.end),
      value: p.value,
      note: p.partial ? 'priced usage only' : undefined,
      previous: p.previous && { title: periodLabel(p.previous.start, p.previous.end), value: p.previous.value },
    }));
  }, [selected, days, gran, daily, todayKey, previous, model.facts]);
  const rangeWords = preset === 'custom' || preset === 'all'
    ? `${dayLabel(range.startKey, 'day', '', true)} to ${dayLabel(range.endKey, 'day', '', true)}`
    : (PRESET_OPTIONS.find((o) => o.value === preset)?.label ?? '').toLowerCase();
  const chartTitle = selected ? `${TILE_META[selected].label} per ${gran}, ${rangeWords}` : '';
  const chartEmpty = selected === 'cost' && costLabel(s).kind === 'unpriced'
    ? 'The provider sent no price for this usage (often a subscription). Pick AI usage to see it.'
    : selected === 'busy' ? 'No work time recorded for these dates and filters.'
    : 'No matching records for this metric in the selected dates.';

  // ── Breakdown ─────────────────────────────────────────────
  const labels = useMemo<BreakdownLabels>(() => ({
    agentName: (id) => rosterById.get(id)?.breakdownName ?? 'Unknown agent',
    projectName: (id) => projects.find((p) => p.id === id)?.name ?? 'Unknown project',
    roleOf: (id) => roleById.get(id) ?? null,
  }), [rosterById, projects, roleById]);
  const entity = (dimension: Dimension, key: string) => {
    if (dimension === 'agent') {
      const agent = rosterById.get(key);
      return { avatar: agent?.avatar, avatarName: agent?.avatarName };
    }
    return dimension === 'project' ? { color: projects.find((p) => p.id === key)?.color ?? null } : {};
  };
  const focusedAgentId = selectedAgentIds.size === 1 ? [...selectedAgentIds][0] : null;
  const toggleFocus = (agentId: string) => setSelectedAgentIds((prev) => (prev.size === 1 && prev.has(agentId) ? new Set() : new Set([agentId])));
  const focusedLabel = selectedLabels.size === 1 ? [...selectedLabels][0] : null;
  const toggleLabel = (label: string) => setSelectedLabels((prev) => (prev.size === 1 && prev.has(label) ? new Set() : new Set([label])));

  // ── Delivery quality: only when there is review and merge work to read ──
  const hasDelivery = s.prOpened + s.prMerged + s.review > 0;
  const latency = useMemo(() => (hasDelivery ? computePipelineLatency(activities, range, timezone) : []), [hasDelivery, activities, range, timezone]);
  const quality = useMemo(() => (hasDelivery ? computeTelemetryAnalytics({
    activities,
    team,
    range,
    now,
    timezone,
    selectedAgentIds: selectedAgentIds.size ? selectedAgentIds : undefined,
    selectedProjectIds: selectedProjectIds.size ? selectedProjectIds : undefined,
    suggestions: taskSuggestions,
    reopens: isDemoMode ? null : reopenQuery.rows,
    reopenTrackingSince: reopenQuery.since,
  }).quality : null), [hasDelivery, activities, team, range, now, timezone, selectedAgentIds, selectedProjectIds, taskSuggestions, isDemoMode, reopenQuery.rows, reopenQuery.since]);

  const filterProjects = useMemo(() => projects.filter((p) => p.status !== 'archived' && canAccessProject(access, p.id)).sort((a, b) => a.name.localeCompare(b.name))
    .map((p) => ({ id: p.id, name: p.name, color: p.color })), [projects, access]);
  const filtered = selectedAgentIds.size > 0 || selectedProjectIds.size > 0 || selectedLabels.size > 0;
  // The same runs in Agents > Runs, when it can list exactly this selection.
  const runsHref = useMemo(() => runsListHref(range, { agentIds: selectedAgentIds, projectIds: selectedProjectIds, labels: selectedLabels }),
    [range, selectedAgentIds, selectedProjectIds, selectedLabels]);
  const clearFilters = () => { setSelectedAgentIds(new Set()); setSelectedProjectIds(new Set()); setSelectedLabels(new Set()); };
  const selectedView = selected ? tileView(selected) : null;
  const dateSpan = (r: typeof range) => {
    const dates = r.startKey === r.endKey ? [r.startKey] : [r.startKey, r.endKey];
    return dates.map(day => {
      const [y, m, d] = day.split('-').map(Number);
      return new Date(y, m - 1, d).toLocaleDateString(appLocale(), {
        month: 'short', day: 'numeric', year: lastRange.startKey.slice(0, 4) === range.endKey.slice(0, 4) ? undefined : 'numeric',
      });
    }).join(' – ');
  };
  const comparison = canCompare && selected && lastModel ? {
    days: days.length,
    change: periodChange(selected, metricValue(selected, s), metricValue(selected, lastModel.totals.sums)),
    active: comparePeriods,
    toggle: () => setComparePeriods(value => !value),
    currentDates: comparePeriods ? dateSpan(range) : '',
    priorDates: comparePeriods ? dateSpan(lastRange) : '',
    includesToday: range.endKey === todayKey,
  } : undefined;
  const unavailable = !measuring && coverage.unavailable;
  const noData = !measuring && !hasData;
  const missing = [
    events.failed && 'agent events',
    reads.runsFailed && 'runs',
    reads.questionsFailed && 'questions',
  ].filter(Boolean).join(', ');
  const pricing = costLabel(s).kind;
  const summaryLabel = (key: MetricKey) => {
    if (key === 'cost' && pricing === 'partial') return 'AI cost (partial)';
    if (key === 'cost' && pricing === 'mixed') return 'AI cost (mixed)';
    if (key === 'profit' && (pricing === 'unpriced' || pricing === 'partial')) return 'Profit (partial)';
    return TILE_META[key].label;
  };
  const coverageNotes = [
    unmatched.length === 1 && `No matching records for ${unmatched[0].name}.`,
    unmatched.length > 1 && `${formatNumber(unmatched.length)} selected agents have no matching records.`,
    s.silent > 0 && `Runs include ${formatNumber(s.silent)} silent ${s.silent === 1 ? 'check' : 'checks'} that used AI without sending a message.`,
    s.untimedReplies > 0 && `${formatNumber(s.untimedReplies)} ${s.untimedReplies === 1 ? 'reply has' : 'replies have'} no recorded time.`,
    usageOnlyDays > 0 && `AI usage was recorded on ${formatNumber(usageOnlyDays)} ${usageOnlyDays === 1 ? 'day' : 'days'} with no runs${reads.runStats?.chats && !selectedProjectIds.size ? ' or replies' : ''}.`,
    pricing === 'mixed' && arranged.shown.some(key => key === 'cost' || key === 'profit') && 'AI cost may exclude unpriced usage.',
    arranged.shown.includes('profit') && (pricing === 'unpriced' || pricing === 'partial') && 'Profit excludes unpriced usage.',
  ].filter(Boolean);
  const summaryNotes = [
    arranged.shown.includes('profit') && caveat,
    (arranged.shown.includes('revenue') || arranged.shown.includes('profit')) && scope.revenue,
    arranged.shown.includes('tasks') && scope.tasks,
    arranged.shown.includes('questions') && scope.questions,
  ].filter(Boolean);
  const notes = [
    focusedLabel && (
      <div key="label" role="status" className="flex flex-wrap items-center justify-between gap-3 text-xs text-zinc-400">
        <p>Only what came from events labelled <span className="font-mono text-zinc-200">{focusedLabel}</span>. Runs, tasks, questions and time carry no labels, so they leave while a label is picked.</p>
        <Button variant="ghost" size="sm" onClick={() => setSelectedLabels(new Set())}>Show everything</Button>
      </div>
    ),
    !measuring && !coverage.incomplete && (stale || priorFailed) && (
      <div key="refresh" role="status" className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-amber-300">{stale
          ? 'Could not refresh the report. Some figures are from the last successful load.'
          : 'Could not load the previous period. The selected dates are still available.'}</p>
        <Button variant="secondary" size="sm" onClick={() => {
          if (events.refreshFailed) events.reload();
          if (reads.refreshFailed) reads.reload();
          if (priorFailed) lastReads.reload();
        }}>Try again</Button>
      </div>
    ),
    !measuring && truncated && (
      <p key="cut" role="status" className="text-xs text-amber-300">
        This range holds more agent records than one read can take, so figures under-report. Narrow the date range for complete numbers.
      </p>
    ),
    !measuring && coverage.incomplete && !unavailable && (
      <div key="failed" role="status" className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-red-300">Could not load {missing}. Figures that depend on them are hidden.</p>
        <Button variant="secondary" size="sm" onClick={coverage.retry}>Try again</Button>
      </div>
    ),
  ].filter(Boolean);

  return (
    <div className="flex flex-col gap-6">
      <section className="glass-card rounded-xl" aria-labelledby="analytics-overview">
        <CardHeader
          toolbar
          id="analytics-overview"
          icon={<BarChart3 />}
          title="Overview"
          description={preset === 'all' ? `${rangeWords}. ${earliestDateKey ? 'Starts with the oldest event in recent activity.' : 'No recent events available. Showing the last 90 days.'} Choose Custom for older dates.` : undefined}
          action={(
            <AnalyticsFilters
              preset={preset} onPreset={setPreset}
              customStart={customStart} customEnd={customEnd} onCustomStart={setCustomStart} onCustomEnd={setCustomEnd}
              todayKey={todayKey}
              projects={filterProjects} selectedProjectIds={selectedProjectIds} onProjects={setSelectedProjectIds}
              agents={filterAgents} selectedAgentIds={selectedAgentIds} onAgents={setSelectedAgentIds}
            />
          )}
        />
        <div className="min-w-0 border-t border-white/[0.06]">
          {notes.length > 0 && <div className="space-y-3 px-4 pt-4 lg:px-5">{notes}</div>}
          {unavailable ? (
            <EmptyState variant="error" title="Could not load the report"
              description={`Could not load ${missing}. Try again with the same dates and filters.`} onRetry={coverage.retry} />
          ) : noData ? (
            filtered ? (
              <EmptyState variant="filtered" title="No records match these filters"
                description="Try a wider date range or clear the filters." onClearFilters={clearFilters} />
            ) : (
              <EmptyState title="No records in this date range"
                description="Try a wider date range." />
            )
          ) : (
            <>
              <StatStrip
                bare layout="summary" label="Report totals" loading={measuring}
                stats={(measuring ? reportTiles.slice(0, 6).map(t => t.key) : arranged.shown).map(key => {
                  const view = tileView(key);
                  return { id: key, label: summaryLabel(key), value: view.value, empty: view.empty };
                })}
              />
              {!measuring && (coverageNotes.length > 0 || summaryNotes.length > 0) && (
                <div className="space-y-1 px-4 pb-3 text-xs text-zinc-400 lg:px-5">
                  {coverageNotes.length > 0 && <p>{coverageNotes.join(' ')}</p>}
                  {summaryNotes.length > 0 && <p>{summaryNotes.join(' · ')}</p>}
                </div>
              )}
              {(measuring || selected) && (
                <AnalyticsChart
                  title={measuring ? `Agent work, ${rangeWords}` : chartTitle}
                  metric={selected}
                  options={available.map(value => ({ value, label: `${TILE_META[value].label} per ${gran}` }))}
                  onPick={setPicked}
                  totalsAction={!measuring && (arranged.more > 0 || expanded) && (
                    <Button variant="ghost" size="sm" className="min-h-8 max-sm:min-h-9"
                      aria-expanded={expanded} onClick={() => setExpanded(v => !v)}>
                      {expanded ? 'Fewer totals' : 'All totals'}
                      <ChevronDown aria-hidden="true" size={14} className={expanded ? 'rotate-180' : undefined} />
                    </Button>
                  )}
                  context={selected && selectedView ? [
                    !arranged.shown.includes(selected) && (selectedView.value ?? (selected !== 'busy' && selectedView.empty)),
                    selectedView.context,
                  ].filter(Boolean).join(' · ') : undefined}
                  coverageNote={selected === 'busy' && s.replies > 0
                    ? 'Includes recorded time for runs and direct chat replies.'
                    : selected === 'runs' && s.replies > 0 ? 'Chat replies are counted separately. A reply can arrive without a recorded run.' : undefined}
                  comparison={comparison}
                  runsHref={runsAvailable && s.run > 0 && !measuring ? runsHref : null}
                  points={points}
                  format={selected ? METRIC_FORMAT[selected] : 'count'}
                  unit={selected ? TILE_META[selected].unit : ''}
                  loading={measuring}
                  empty={chartEmpty}
                />
              )}
            </>
          )}
        </div>
      </section>

      <AnalyticsBreakdown
        incomplete={coverage.incomplete}
        facts={model.facts}
        totals={model.totals}
        metric={selected}
        metricLabel={selected ? TILE_META[selected].label : null}
        showMoney={model.money.show && !underLabel}
        projectCaveat={projectRowsCaveat}
        labels={labels}
        entity={entity}
        loading={measuring}
        focusedAgentId={focusedAgentId}
        onFocusAgent={toggleFocus}
        focusedLabel={focusedLabel}
        onFocusLabel={toggleLabel}
        subscriptionLine={subscriptionLine}
      />

      {/* Cards side by side share one height (DESIGN.md Rule 14): each cell stretches, and its card fills it. */}
      {!coverage.incomplete && customCards.length > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {customCards.map(({ key, title, size, component: Body }) => (
            <div key={key} aria-label={title} role="region" className={`${size === 'half' ? '' : 'lg:col-span-2'} flex min-w-0 flex-col [&>*]:flex-1`}>
              <Body
                range={range}
                timezone={timezone}
                now={now}
                selectedAgentIds={selectedAgentIds}
                selectedProjectIds={selectedProjectIds}
                model={model}
                activities={activities}
                fleetActivities={isDemoMode ? NO_FLEET : events.fleet}
                attribution={isDemoMode ? undefined : events.attribution}
                measuring={measuring}
              />
            </div>
          ))}
        </div>
      )}

      {!measuring && hasDelivery && quality && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6" role="region" aria-label="Delivery quality">
            <QualityCard quality={quality} measuring={reopenQuery.loading} />
            <Card icon={Clock} title="Where work waits">
              {latency.length === 0 ? (
                <EmptyState compact title="No handoffs in this range" description="Wait times appear after a review, fix or merge." />
              ) : (
                <div className="divide-y divide-white/[0.06]">
                  {latency.map((stage) => (
                    <div key={stage.key} className="px-4 lg:px-5 py-3 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm text-zinc-300 truncate">{stage.label}</p>
                        <p className="text-[11px] text-zinc-500">
                          {stage.samples > 0 ? `${stage.samples} handoff${stage.samples === 1 ? '' : 's'}` : 'none in range'}
                        </p>
                      </div>
                      <div className="text-right flex-shrink-0">
                        {stage.notTracked ? (
                          <span className="text-xs text-zinc-500">Not tracked</span>
                        ) : stage.medianMs === null ? (
                          <span className="text-sm text-zinc-500">None</span>
                        ) : (
                          <>
                            <p className="text-sm font-semibold text-white tabular-nums">{formatMetric(stage.medianMs, 'duration')}</p>
                            <p className="text-[11px] text-zinc-500">worst {fmtDuration(stage.worstMs ?? 0)}</p>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>
        </div>
      )}

      {editsPlans && <ProviderPlans />}
    </div>
  );
}
