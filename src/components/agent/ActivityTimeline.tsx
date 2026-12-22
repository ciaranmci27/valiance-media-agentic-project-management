'use client';

import { Pill, sentenceCase } from '@/components/ui/Pill';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { Activity, ChevronDown, ExternalLink } from 'lucide-react';
import { Tooltip } from '@/components/ui/Tooltip';
import { Avatar } from '@/components/ui/Avatar';
import Modal from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { ShowMore } from '@/components/ui/ShowMore';
import { EmptyState } from '@/components/ui/EmptyState';
import { Bone, Skeleton } from '@/components/ui/Skeleton';
import { GroupLabel, RailCard, SubNav } from '@/components/projects/TabLayout';
import { AgentActivity, TeamActivity } from '@/lib/types';
import { isTelemetryEvent } from '@/lib/agent-events';
import { activityAfterName, teamActivityHref } from '@/lib/team-activity';
import { appLocale } from '@/lib/region';
import { formatInZone } from '@/lib/time-format';
import { taskPath } from '@/lib/task-path';

const MAX_VISIBLE = 15;

type FeedFilter = 'all' | 'team' | 'agents';
const FEED_FILTERS: FeedFilter[] = ['all', 'team', 'agents'];
// Per viewer and per browser: which feed they last chose.
const FEED_FILTER_KEY = 'project-activity-filter';

function readFeedFilter(): FeedFilter {
  if (typeof window === 'undefined') return 'all';
  try {
    const saved = window.localStorage.getItem(FEED_FILTER_KEY) as FeedFilter | null;
    if (saved && FEED_FILTERS.includes(saved)) return saved;
  } catch { /* storage blocked: start on All */ }
  return 'all';
}

type FeedItem =
  | { kind: 'agent'; id: string; created_at: string; entry: AgentActivity }
  | { kind: 'team'; id: string; created_at: string; entry: TeamActivity };

interface ActivityTimelineProps {
  /** Scope the feed to one project (also hides the redundant project label). */
  projectId?: string;
  /** Bound the list height, e.g. on pages where the card must not grow the page. */
  listMaxHeightClass?: string;
  /**
   * What people on the team did. Given, the feed blends it with the agents'
   * activity and offers All / Team / Agents; without it the feed is agents only.
   */
  teamEntries?: TeamActivity[];
  /** Agent rows already read by the caller (scoped to the project), instead of the store's feed. */
  agentEntries?: AgentActivity[];
  /** The caller is still reading the rows: shows placeholders, not an empty state. */
  loading?: boolean;
  /** The caller could not read the rows: says so instead of claiming there is nothing. */
  failed?: boolean;
  onRetry?: () => void;
  /**
   * card: its own "Recent activity" card (the project Overview). none: just
   * the filter and the list inside a task. Profile: one known agent.
   */
  frame?: 'card' | 'none' | 'profile';
  /** How many entries show before "View all". */
  visible?: number;
  /**
   * Scope the lines to one task: its title in a line reads "this task", and
   * team rows are not links (they would lead back to the same task).
   */
  taskTitle?: string;
}

/** A line about a task, read inside that task: its quoted title becomes "this task". */
function withinTask(text: string, title: string | undefined): string {
  if (!title) return text;
  return text.split(`task "${title}"`).join('this task').split(`"${title}"`).join('this task');
}

export function ActivityTimeline({
  projectId, listMaxHeightClass, teamEntries, agentEntries, loading = false, failed = false, onRetry,
  frame = 'card', visible = MAX_VISIBLE, taskTitle,
}: ActivityTimelineProps = {}) {
  const { agentActivity: storeActivity, team, projects } = useApp();
  const { access } = useAuth();
  const profile = frame === 'profile';
  const blended = teamEntries !== undefined;
  // Telemetry (token counters, turn runtimes) is machine measurement at a volume
  // that buries the narrative. The store already excludes it; this filter keeps
  // the guarantee local so a future data source cannot quietly flood the feed.
  const agentActivity = useMemo(
    () => (agentEntries ?? storeActivity).filter(a =>
      !isTelemetryEvent(a.activity_type) && (!projectId || a.project_id === projectId)
    ),
    [agentEntries, storeActivity, projectId],
  );
  const [filter, setFilter] = useState<FeedFilter>(readFeedFilter);
  const chooseFilter = (next: FeedFilter) => {
    setFilter(next);
    try { window.localStorage.setItem(FEED_FILTER_KEY, next); } catch { /* not remembered */ }
  };
  // The filter only means something when both kinds are there to choose from.
  const showFilter = blended && agentActivity.length > 0;
  const activeFilter: FeedFilter = showFilter ? filter : 'all';
  const feed = useMemo<FeedItem[]>(() => {
    const agentItems: FeedItem[] = agentActivity.map(entry => ({ kind: 'agent', id: `agent:${entry.id}`, created_at: entry.created_at, entry }));
    const teamItems: FeedItem[] = (teamEntries ?? []).map(entry => ({ kind: 'team', id: `team:${entry.id}`, created_at: entry.created_at, entry }));
    if (activeFilter === 'team') return teamItems;
    if (activeFilter === 'agents') return agentItems;
    return [...teamItems, ...agentItems];
  }, [agentActivity, teamEntries, activeFilter]);
  const [showAll, setShowAll] = useState(false);
  const [selected, setSelected] = useState<AgentActivity | null>(null);

  const getAgentName = (id: string) => team.find(m => m.id === id)?.name || 'Agent';
  const getProjectName = (id: string | null) => {
    if (!id) return null;
    return projects.find(p => p.id === id)?.name || null;
  };

  const formatFullTimestamp = (ts: string) =>
    formatInZone(ts, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
    });

  const formatTime = (ts: string) => {
    const date = new Date(ts);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);
    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays < 7) return `${diffDays}d ago`;
    return date.toLocaleDateString(appLocale(), { month: 'short', day: 'numeric' });
  };

  const getDayLabel = (ts: string) => {
    const date = new Date(ts);
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    const entryDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());

    if (entryDate.getTime() === today.getTime()) return 'Today';
    if (entryDate.getTime() === yesterday.getTime()) return 'Yesterday';
    return date.toLocaleDateString(appLocale(), { month: 'short', day: 'numeric' });
  };

  // Group by day
  const grouped = useMemo(() => {
    const sorted = [...feed].sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );

    const limited = showAll ? sorted : sorted.slice(0, visible);

    const groups: { label: string; entries: typeof sorted }[] = [];
    let currentLabel = '';

    for (const entry of limited) {
      const label = getDayLabel(entry.created_at);
      if (label !== currentLabel) {
        currentLabel = label;
        groups.push({ label, entries: [] });
      }
      groups[groups.length - 1].entries.push(entry);
    }

    return groups;
  }, [feed, showAll, visible]);

  const totalCount = feed.length;
  const emptyLabel = failed ? 'Activity could not load. Reload the page to try again.' : activeFilter === 'team' || (blended && agentActivity.length === 0) ? 'No team activity yet'
    : activeFilter === 'agents' || !blended ? 'No agent activity yet' : 'No activity yet';

  // Only a mixed feed needs a team or agents filter.
  const filterNav = showFilter ? (
    <SubNav
      label="Show activity from"
      items={[
        { key: 'all', label: 'All', count: agentActivity.length + (teamEntries?.length ?? 0) },
        { key: 'team', label: 'Team', count: teamEntries?.length ?? 0 },
        { key: 'agents', label: 'Agents', count: agentActivity.length },
      ]}
      active={activeFilter}
      onChange={chooseFilter}
    />
  ) : undefined;
  const pad = profile ? 'px-4 py-3 lg:px-5' : frame === 'card' ? 'px-4 pb-4 lg:px-5 lg:pb-5' : '';
  const body = loading ? (
    <Skeleton className={`${pad} space-y-0.5`} label="Loading activity">
      <div className="pb-2"><Bone className="h-4 w-20" /></div>
      {Array.from({ length: Math.min(visible, frame === 'card' ? 4 : 10) }, (_, n) => (
        <div key={n} className="flex items-start gap-2.5 py-1.5">
          {!profile && <Bone className="mt-0.5 h-5 w-5 shrink-0 rounded-full" />}
          <div className="flex-1 space-y-1.5">
            <Bone className="h-3 w-3/4" />
            <Bone className="h-2.5 w-1/3" />
          </div>
          <Bone className="mt-0.5 h-3 w-12" />
        </div>
      ))}
    </Skeleton>
  ) : grouped.length > 0 ? (
    <div className={pad}>
      {grouped.map((group) => (
        <div key={group.label} className="mb-4 last:mb-0">
          {/* Day label */}
          <GroupLabel className="mb-2">{group.label}</GroupLabel>

          {/* Entries */}
          <div className="space-y-0.5">
            {group.entries.map((item) => {
              if (item.kind === 'team') {
                const entry = item.entry;
                const member = entry.user_id ? team.find(m => m.id === entry.user_id) : undefined;
                const name = member?.name || 'Someone';
                const projectName = projectId ? null : getProjectName(entry.project_id);
                const detail = typeof entry.metadata?.preview === 'string' ? entry.metadata.preview
                  : typeof entry.metadata?.note === 'string' ? entry.metadata.note : '';
                const href = taskTitle === undefined ? teamActivityHref(entry, access) : null;
                const teamInner = (
                  <>
                    <div className="flex-shrink-0 mt-0.5" aria-hidden="true">
                      <Avatar name={name} src={member?.avatar || undefined} size="xs" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-xs text-zinc-300 leading-relaxed break-words">
                        <span className="font-medium">{name}</span>{' '}
                        <span className="text-zinc-400">{activityAfterName(withinTask(entry.description, taskTitle))}</span>
                      </p>
                      {(projectName || detail) && (
                        <p className="text-[11px] text-zinc-500 mt-0.5 truncate">
                          {[projectName, detail].filter(Boolean).join(' · ')}
                        </p>
                      )}
                    </div>
                    <time
                      dateTime={entry.created_at}
                      title={formatFullTimestamp(entry.created_at)}
                      className="text-[11px] text-zinc-600 flex-shrink-0 mt-0.5"
                    >
                      {formatTime(entry.created_at)}
                    </time>
                  </>
                );
                const rowClass = 'w-full text-left flex items-start gap-2.5 py-1.5 px-1 -mx-1 rounded-md';
                // A person's action names the thing it touched, so it goes straight there.
                return href ? (
                  <Link
                    key={item.id}
                    href={href}
                    className={`${rowClass} hover:bg-white/[0.04] focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 transition-colors`}
                  >
                    {teamInner}
                  </Link>
                ) : (
                  <div key={item.id} className={rowClass}>{teamInner}</div>
                );
              }
              const entry = item.entry;
              // Identity is the read pattern once several agents interleave:
              // "who did what" beats "what type of event was this", so the
              // marker is the agent, not the activity type. Identity comes
              // from the member row (name, avatar), never from code.
              const agentName = getAgentName(entry.agent_id);
              const agentAvatar = team.find(m => m.id === entry.agent_id)?.avatar;
              // Scoped to one project, the project label is pure noise.
              const projectName = projectId ? null : getProjectName(entry.project_id);
              // The plugins stamp a "Verified" receipt flag on nearly every
              // entry. As a constant it carries nothing; only its absence is
              // information, so hide the normal case and surface the anomaly.
              const description = entry.description === 'Verified' ? null : entry.description;
              const unverified = entry.description === 'Unverified';
              const inner = (
                <>
                  {!profile && <div className="flex-shrink-0 mt-0.5" aria-hidden="true">
                    <Avatar name={agentName} src={agentAvatar || undefined} size="xs" />
                  </div>}

                  {/* Content */}
                  <div className="flex-1 min-w-0">
                    {/* Agent titles carry PR links, which are single
                        unbreakable tokens: without break-words the line
                        runs past the card instead of wrapping in it. */}
                    <p className="text-xs text-zinc-300 leading-relaxed break-words">
                      {!profile && <>
                        <span className="font-medium">{agentName}</span>
                        <span className="text-zinc-600">{' - '}</span>
                      </>}
                      <span className={profile ? 'text-sm text-zinc-200' : 'text-zinc-400'}>{withinTask(entry.title, taskTitle)}</span>
                    </p>
                    {(projectName || description || unverified) && (
                      <p className="text-[11px] text-zinc-500 mt-0.5 truncate">
                        {unverified && (
                          <span className="text-amber-400 font-semibold">Unverified · </span>
                        )}
                        {[projectName, unverified ? null : description].filter(Boolean).join(' · ')}
                      </p>
                    )}
                  </div>

                  {/* Time (hover for the exact timestamp) */}
                  <Tooltip content={formatFullTimestamp(entry.created_at)}>
                    <span className="text-[11px] text-zinc-600 flex-shrink-0 mt-0.5 cursor-default" tabIndex={0}>
                      {formatTime(entry.created_at)}
                    </span>
                  </Tooltip>
                </>
              );

              // A modal, not navigation: landing on the project page said
              // nothing about the event, while the entry itself carries the
              // full description the feed truncates. Jumping to the task or
              // project stays one click away inside the modal.
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelected(entry)}
                  className="w-full text-left flex items-start gap-2.5 py-1.5 px-1 -mx-1 rounded-md group/entry hover:bg-white/[0.04] focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 transition-colors"
                >
                  {inner}
                </button>
              );
            })}
          </div>
        </div>
      ))}

      {/* Show more */}
      {!profile && !showAll && totalCount > visible && (
        <button
          onClick={() => setShowAll(true)}
          className="w-full flex items-center justify-center gap-1 py-2 text-xs text-brand-300 hover:text-brand-300 transition-colors"
        >
          View all ({totalCount})
          <ChevronDown size={12} />
        </button>
      )}
    </div>
  ) : failed && onRetry ? (
    <EmptyState compact variant="error" title="Could not load activity" onRetry={onRetry} />
  ) : frame === 'card' ? (
    <div className="py-8 text-center">
      <Activity className="mx-auto mb-2 text-zinc-600" size={24} />
      <p className="text-sm text-zinc-500">{emptyLabel}</p>
    </div>
  ) : (
    <p className="text-sm text-zinc-500">{emptyLabel}</p>
  );

  return (
    <>
      {frame === 'card' ? (
        <RailCard
          title="Recent activity"
          icon={<Activity size={16} className="text-zinc-400" aria-hidden="true" />}
          action={filterNav}
          className="overflow-hidden lg:flex lg:flex-col lg:h-full lg:min-h-0"
          bodyClassName={`lg:flex-1 lg:min-h-0 overflow-y-auto board-column-scroll ${listMaxHeightClass ?? 'max-h-[400px] lg:max-h-none'}`}
        >
          {body}
        </RailCard>
      ) : profile ? (
        <>
          {loading || grouped.length ? body : <div className={pad}>{body}</div>}
          {!loading && !showAll && <ShowMore divider shown={visible} total={totalCount} step={totalCount}
            noun="actions" onMore={() => setShowAll(true)} />}
        </>
      ) : (
        <div>
          {filterNav && <div className="mb-3">{filterNav}</div>}
          {body}
        </div>
      )}

      {selected && (() => {
        const agentName = getAgentName(selected.agent_id);
        const member = team.find(m => m.id === selected.agent_id);
        const projectName = getProjectName(selected.project_id);
        const verification = selected.description === 'Verified' || selected.description === 'Unverified'
          ? selected.description : null;
        const description = verification ? null : selected.description;
        // The most specific place this entry references, offered as a button
        // rather than being the click's destination.
        const jumpHref = selected.reference_type === 'lead' && selected.reference_id
          ? `/leads/${selected.reference_id}`
          : selected.reference_type === 'contact' && selected.reference_id
            ? `/contacts/${selected.reference_id}`
            : selected.project_id
              ? selected.reference_type === 'task' && selected.reference_id
                ? taskPath(selected.reference_id)
                : `/projects/${selected.project_id}`
              : null;
        const jumpLabel = selected.reference_type === 'task' ? 'View Task'
          : selected.reference_type === 'lead' ? 'View Lead'
          : selected.reference_type === 'contact' ? 'View Contact'
          : 'View Project';
        // Primitive metadata rows are worth showing (counts, urls, flags);
        // nested objects are receipt plumbing and stay hidden.
        const metaRows = Object.entries(selected.metadata || {})
          .filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v))
          .slice(0, 8);
        return (
          <Modal isOpen onClose={() => setSelected(null)} title="Activity details" size="md">
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-3">
                <Avatar name={agentName} src={member?.avatar || undefined} size="md" />
                <div className="min-w-0 flex-1 basis-32 wrap-anywhere">
                  <p className="text-sm font-semibold text-white">{agentName}</p>
                  <p className="text-xs text-zinc-500">{formatFullTimestamp(selected.created_at)}</p>
                </div>
                <Pill className="ml-auto">{sentenceCase(selected.activity_type)}</Pill>
              </div>

              <div className="bg-surface-raised rounded-lg p-3 border border-white/[0.08]">
                <p className="text-sm text-zinc-100 leading-relaxed whitespace-pre-line break-words">{selected.title}</p>
                {description && (
                  <p className="text-sm text-zinc-400 leading-relaxed whitespace-pre-line break-words mt-2">{description}</p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                {projectName && <Pill>{projectName}</Pill>}
                {verification && <Pill tone={verification === 'Verified' ? 'good' : 'waiting'}>{verification}</Pill>}
              </div>

              {metaRows.length > 0 && (
                <div className="bg-surface-raised rounded-lg p-3 border border-white/[0.08]">
                  <p className="text-xs font-semibold text-zinc-400 mb-1.5">Details</p>
                  <dl className="space-y-1">
                    {metaRows.map(([key, value]) => (
                      <div key={key} className="flex items-start gap-2 text-xs">
                        <dt className="max-w-1/2 wrap-anywhere text-zinc-500 flex-shrink-0">{key.replace(/_/g, ' ')}</dt>
                        <dd className="text-zinc-300 break-all">
                          {typeof value === 'string' && value.startsWith('http') ? (
                            <a href={value} target="_blank" rel="noreferrer" className="text-brand-300 hover:underline">{value}</a>
                          ) : typeof value === 'string' && /^[a-z0-9]+(-[a-z0-9]+)+$/.test(value) ? (
                            // Slug-shaped values (question ids and the like) read as words
                            value.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
                          ) : String(value)}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
              )}

              <div className="flex flex-wrap justify-end gap-3 border-t border-white/[0.08] pt-3">
                <Button type="button" variant="secondary" onClick={() => setSelected(null)}>Close</Button>
                {jumpHref && (
                  <Button href={jumpHref} onClick={() => setSelected(null)} icon={<ExternalLink size={14} aria-hidden="true" />}>
                    {jumpLabel}
                  </Button>
                )}
              </div>
            </div>
          </Modal>
        );
      })()}
    </>
  );
}
