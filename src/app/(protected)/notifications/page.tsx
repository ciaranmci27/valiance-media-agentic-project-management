'use client';

import { useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Bell, CheckCheck, CheckCircle2 } from 'lucide-react';
import { Header } from '@/components/layout/Header';
import { Tooltip } from '@/components/ui/Tooltip';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { ShowMore, SHOW_MORE_STEP as STEP } from '@/components/ui/ShowMore';
import { SubNav } from '@/components/ui/Tabs';
import { toast } from '@/components/ui/Toast';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { applyInBatches } from '@/components/notifications/group-selection';
import { UpdateRow } from '@/components/notifications/UpdateRow';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { aiHomeAccess } from '@/lib/ai-home';
import { useGroupedUpdates, useNotificationsScope, useUpdates } from '@/lib/use-updates';
import { useNeedsYouActions } from '@/lib/needs-you-actions';
import { FilterButton, FilterOption, FilterSection } from '@/components/ui/FilterButton';
import { UpdateGroupRow } from '@/components/notifications/UpdateGroupRow';
import {
  NO_UPDATE_FILTERS, notificationsNeedsHref, notificationsView, safeNotificationLink, updateFilterCount,
  type NotificationGroup, type NotificationView, type NotificationsView, type UpdateFilters,
} from '@/lib/notifications';
import { openLink } from '@/lib/panels';

const captions = {
  updates: 'Review new updates and mark them done as you go.',
  done: 'Revisit updates you marked as done or reopen them.',
};

export default function NotificationsPage() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { team, tasks, projects, visibleProjects } = useApp();
  const { teamMemberId, access } = useAuth();
  const scope = useNotificationsScope();
  const view = notificationsView(searchParams.get('view'));
  // Needs you moved to My Tasks: an old link (an email, a bookmark) lands there, the open task kept.
  const needsHref = notificationsNeedsHref(searchParams, aiHomeAccess({
    role: access?.role, agentsOn: isModuleEnabled(access, 'agents'), assistantsOn: false, manageAgents: hasPermission(access, 'agents.manage'),
  }));
  // Done lists each notice; Updates lists them grouped by what they are about.
  const updates = useUpdates('done', scope, !needsHref && view === 'done');
  const [filters, setFilters] = useState<UpdateFilters>(NO_UPDATE_FILTERS);
  const grouped = useGroupedUpdates(filters, scope, !needsHref && view === 'updates');
  const actions = useNeedsYouActions();
  const [shown, setShown] = useState(STEP);
  const [markingAll, setMarkingAll] = useState(false);
  const filterCount = updateFilterCount(filters);
  const listKey = JSON.stringify([teamMemberId, scope, filters]);
  const projectChoices = useMemo(() => [...visibleProjects].sort((x, y) => x.name.localeCompare(y.name)), [visibleProjects]);

  useEffect(() => {
    if (needsHref) router.replace(needsHref);
  }, [needsHref, router]);

  const setView = (next: NotificationsView) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set('view', next);
    params.delete('task');
    setShown(STEP);
    window.history.replaceState(null, '', `${pathname}?${params}`);
  };

  // Only a path in this app is followed, whatever the row holds.
  const follow = (n: NotificationView) => {
    const link = safeNotificationLink(n.link);
    if (link) openLink(link);
  };

  const open = async (target: NotificationView, rows: NotificationView[]) => {
    const unread = rows.filter(row => !row.is_read).map(row => row.id);
    const write = applyInBatches(unread, async batch => (await actions.markRead(batch, scope)).status === 'done');
    follow(target);
    if ((await write).length !== unread.length) toast('error', 'Could not mark every update as read');
  };

  const markAll = async () => {
    setMarkingAll(true);
    if (!(await updates.markAllRead())) toast('error', 'Could not mark all updates as read');
    setMarkingAll(false);
  };

  const setDone = (ids: string[], done: boolean) => applyInBatches(ids, async batch => {
    const result = await actions.markDone(batch, done, scope);
    return result.status === 'done' && result.data.updated === batch.length;
  });

  const undoDone = async (ids: string[]) => {
    if ((await setDone(ids, false)).length !== ids.length) toast('error', 'Check Done for updates that could not be reopened');
  };

  const done = async (ids: string[]) => {
    const saved = await setDone(ids, true);
    if (!saved.length) {
      toast('error', 'Could not confirm Done. Check your updates and try again.');
      return;
    }
    const partial = saved.length !== ids.length;
    const words = partial ? `Confirmed ${saved.length} of ${ids.length} updates as done`
      : saved.length === 1 ? 'Marked done' : `${saved.length} updates marked done`;
    toast(partial ? 'warning' : 'success', words, { action: { label: 'Undo', onClick: () => void undoDone(saved) } });
  };

  const restoreDone = async (id: string) => {
    if (!(await updates.setDone(id, true))) toast('error', 'Could not mark it done');
  };

  const notDone = async (n: NotificationView) => {
    if (!(await updates.setDone(n.id, false))) {
      toast('error', 'Could not bring it back');
      return;
    }
    toast('success', 'Back in Updates', { action: { label: 'Undo', onClick: () => void restoreDone(n.id) } });
  };

  /** What a group is about, by name: its task's title or its project's name, when this person can see it. */
  const placeOf = (group: NotificationGroup): string | null => {
    const id = group.latest.entity_id;
    if (!id) return null;
    if (group.latest.entity_type === 'task') return tasks.find((t) => t.id === id)?.title ?? null;
    if (group.latest.entity_type === 'project') return projects.find((p) => p.id === id)?.name ?? null;
    return null;
  };

  const doneList = updates.items.slice(0, shown);
  const groupList = grouped.groups.slice(0, shown);
  const listed = view === 'done' ? updates.items.length : grouped.groups.length;
  const list = view === 'done' ? updates : grouped;
  const total = list.hasMore ? Math.max(list.total ?? listed, listed) : listed;
  const showMore = async () => {
    if (list.loadingMore) return;
    const next = shown + STEP;
    if (next > listed && list.hasMore && !(await list.loadMore())) return;
    setShown(next);
  };

  const subNav = useMemo(() => [
    { key: 'updates' as const, label: 'Updates', count: updates.unread },
    { key: 'done' as const, label: 'Done' },
  ], [updates.unread]);

  const { loading, failed, reload } = list;

  const filterButton = (
    <FilterButton focusPanel activeCount={filterCount} onClear={() => { setFilters(NO_UPDATE_FILTERS); setShown(STEP); }} title="Filter updates">
      <FilterSection label="From">
        <FilterOption selected={filters.fromAgents} onToggle={() => { setFilters({ ...filters, fromAgents: !filters.fromAgents }); setShown(STEP); }}>Agents only</FilterOption>
      </FilterSection>
      {projectChoices.length > 0 && (
        <FilterSection label="Projects">
          {projectChoices.map((project) => {
            const on = filters.projectIds.includes(project.id);
            return (
              <FilterOption key={project.id} selected={on} onToggle={() => {
                if (!on && filters.projectIds.length >= 50) {
                  toast('info', 'Choose up to 50 projects');
                  return;
                }
                setFilters({ ...filters, projectIds: on ? filters.projectIds.filter((id) => id !== project.id) : [...filters.projectIds, project.id] });
                setShown(STEP);
              }}>
                <span className="truncate">{project.name}</span>
              </FilterOption>
            );
          })}
        </FilterSection>
      )}
    </FilterButton>
  );

  return (
    <div className="animate-fadeIn min-h-screen page-read mx-auto">
      <Header
        title="Notifications"
        wrapTitle
        subtitle={captions[view]}
        subtitleOptions={Object.values(captions)}
      />

      <div className="space-y-6 p-4 lg:p-6">
        <div className="card-toolbar flex flex-wrap items-center justify-between gap-2">
          <SubNav label="Show" active={view} onChange={setView} items={subNav} />
          {view === 'updates' && !needsHref && (
            <div className="flex max-w-full flex-wrap items-center gap-2">
              {filterButton}
              {filterCount === 0 && updates.unread > 0 && (
                <Tooltip content="Mark all read">
                  <Button variant="secondary" size="sm" className="max-sm:w-10" aria-label="Mark all read" disabled={markingAll} aria-busy={markingAll || undefined}
                    onClick={() => void markAll()} icon={<CheckCheck size={16} aria-hidden="true" />}>
                    <span className="hidden sm:inline">Mark all read</span>
                  </Button>
                </Tooltip>
              )}
            </div>
          )}
        </div>

        {needsHref ? null : loading ? (
          <SkeletonRows label="Loading notifications" rows={4} leading="icon" action className="glass-card overflow-hidden rounded-xl" />
        ) : failed && !listed ? (
          <EmptyState framed variant="error" title="Could not load notifications" description="Check your connection, then try again." onRetry={reload} />
        ) : listed === 0 ? (
          view === 'done' ? (
            <EmptyState framed icon={<CheckCircle2 />} title="Nothing marked done" description="Updates you mark done move here, so you can bring one back." />
          ) : filterCount > 0 ? (
            <EmptyState framed variant="filtered" title="No updates match" description="Choose different projects or clear the filters." onClearFilters={() => setFilters(NO_UPDATE_FILTERS)} />
          ) : (
            <EmptyState framed icon={<Bell />} title="You are all caught up" description="Comments, assignments and changes on your work show here as they happen." />
          )
        ) : (
          <div className="glass-card overflow-hidden rounded-xl">
            {failed && <EmptyState compact variant="error" title="Could not refresh notifications" description="Showing the last updates we received." onRetry={reload} />}
            <ul className="divide-y divide-white/[0.06]">
              {view === 'done' ? doneList.map((n) => (
                <li key={n.id}>
                  <UpdateRow notification={n} team={team} viewerId={teamMemberId ?? null} onOpen={follow} onDone={(row) => void notDone(row)} doneView />
                </li>
              )) : groupList.map((group) => (
                <li key={listKey + group.group_key}>
                  <UpdateGroupRow
                    group={group}
                    place={placeOf(group)}
                    team={team}
                    viewerId={teamMemberId ?? null}
                    filters={filters}
                    onOpen={open}
                    onDone={done}
                    scope={scope}
                  />
                </li>
              ))}
            </ul>
            {list.moreFailed ? (
              <EmptyState compact variant="error" title="Could not load more notifications" onRetry={() => void showMore()} retrying={list.loadingMore} />
            ) : list.hasMore && list.total == null && shown >= listed ? (
              <div className="flex justify-center border-t border-white/[0.06] py-3">
                <Button variant="ghost" size="sm" disabled={list.loadingMore} aria-busy={list.loadingMore} onClick={() => void showMore()}>Show more</Button>
              </div>
            ) : (
              <ShowMore shown={Math.min(shown, listed)} total={total} busy={list.loadingMore} onMore={() => void showMore()} noun={view === 'done' ? 'notifications' : 'groups of updates'} className="border-t border-white/[0.06]" />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
