'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { ShowMore, SHOW_MORE_STEP } from '@/components/ui/ShowMore';
import { UpdateRow } from '@/components/notifications/UpdateRow';
import { matchingGroupRows } from './group-selection';
import { useDemo } from '@/lib/demo-context';
import { fetchGroupRows, NOTIFICATION_TABLES, notificationGroupsRead } from '@/lib/reads';
import { loadRead, peekRead, readSettled, useRead } from '@/lib/query-cache';
import { groupLabel, type NotificationGroup, type NotificationScope, type NotificationView, type UpdateFilters } from '@/lib/notifications';

type Member = { id: string; name: string; avatar?: string | null; role: string };
type Intent = 'read' | 'done';

/** Expansion, opening and Done share the same filtered rows and invalidation. */
export function UpdateGroupRow({ group, place, team, viewerId, onOpen, onDone, filters, scope }: {
  group: NotificationGroup;
  scope: NotificationScope;
  filters: UpdateFilters;
  place: string | null;
  team: readonly Member[];
  viewerId: string | null;
  onOpen: (target: NotificationView, rows: NotificationView[]) => Promise<void>;
  onDone: (ids: string[]) => Promise<void>;
}) {
  const { isDemoMode } = useDemo();
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(SHOW_MORE_STEP);
  const [pending, setPending] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ key: string; intent: Intent } | null>(null);
  const many = group.group_count > 1;
  const listId = `update-group-${group.group_key}`;
  const feed = notificationGroupsRead(filters, isDemoMode, scope);
  const read = {
    key: `${feed.key}:rows:${viewerId}:${group.group_key}:${group.latest.id}:${group.group_count}`,
    tables: NOTIFICATION_TABLES,
    load: () => matchingGroupRows(group, filters,
      new Set(isDemoMode ? team.filter(m => m.role === 'agent').map(m => m.id) : []),
      cursor => fetchGroupRows(group.group_key, isDemoMode, scope, cursor)),
  };
  const retry = failed?.key === read.key ? failed.intent : null;
  const expanded = useRead(open && many ? read : null);
  const rows = expanded.data;
  const active = useRef<string | null>(read.key);
  useLayoutEffect(() => {
    active.current = read.key;
    return () => { active.current = null; };
  }, [read.key]);

  const act = async (intent: Intent, child?: NotificationView) => {
    if (pending) return;
    setPending(child?.id ?? 'group');
    setFailed(null);
    try {
      const target = child ?? group.latest;
      let selection = [target];
      if (!child && many && (intent === 'done' || group.unread_count > 0)) {
        try {
          selection = await loadRead(read);
          if (active.current !== read.key) return;
          if (peekRead(read) !== selection || !readSettled(read)) throw new Error('The selected updates changed');
        } catch {
          setFailed({ key: read.key, intent });
          return;
        }
      }
      if (intent === 'read') await onOpen(target, selection);
      else await onDone(selection.map(row => row.id));
    } finally {
      setPending(null);
    }
  };

  return (
    <div>
      <UpdateRow
        notification={group.latest}
        title={groupLabel(group, place)}
        message={many ? group.latest.title : undefined}
        unread={group.unread_count > 0}
        team={team}
        viewerId={viewerId}
        busy={pending === 'group'}
        blocked={!!pending}
        onOpen={() => void act('read')}
        onDone={() => void act('done')}
        extra={many && (
          <IconButton
            size="sm"
            icon={<ChevronDown className={`transition-transform ${open ? 'rotate-180' : ''}`} />}
            label={open ? 'Hide updates' : `Show ${group.group_count} updates`}
            tooltipPosition="left"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            onClick={() => setOpen(!open)}
          />
        )}
      />
      {retry && (
        <EmptyState compact variant="error" title={retry === 'done' ? 'Could not mark this group done' : 'Could not open this group'} onRetry={() => void act(retry)} />
      )}
      {open && many && (
        <div id={listId} className="border-t border-white/[0.04] bg-white/[0.015]">
          {!retry && (expanded.failed || expanded.refreshFailed) ? (
            <EmptyState compact variant="error" title="Could not load these updates" onRetry={expanded.reload} />
          ) : !rows ? (
            !retry && <p className="px-4 py-3 text-xs text-zinc-400" role="status">Loading updates</p>
          ) : (
            <>
              <ul className="divide-y divide-white/[0.04]">
                {rows.slice(0, shown).map(n => (
                  <li key={n.id}>
                    <UpdateRow
                      nested notification={n} team={team} viewerId={viewerId}
                      busy={pending === n.id}
                      blocked={!!pending}
                      onOpen={() => void act('read', n)}
                      onDone={() => void act('done', n)}
                    />
                  </li>
                ))}
              </ul>
              <ShowMore shown={shown} total={rows.length} noun="updates" onMore={() => setShown(shown + SHOW_MORE_STEP)} />
            </>
          )}
        </div>
      )}
    </div>
  );
}
