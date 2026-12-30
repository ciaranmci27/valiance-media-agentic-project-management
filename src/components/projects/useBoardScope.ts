'use client';

import { useEffect, useLayoutEffect, useRef } from 'react';
import { useApp, defaultFilters } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { legacyScope, rememberScope, isBoardScope, scopeOfFilter, type BoardScope } from '@/lib/board-default';
import { readSaved, writeSaved } from '@/lib/use-remembered';
import { openingAssignees, type SavedView } from '@/lib/project-experience';

function browserScope(key: string) {
  const choice = readSaved(key, isBoardScope);
  return choice.found ? choice.value : null;
}

/** Whose tasks a project opens on. Choosing Me or everyone is remembered for
 * next time (a link or a saved view is not). Published defaults replace the
 * old automatic browser preference. */
export function useBoardScope(projectId: string, url: string | null, scope: BoardScope | null, saved: SavedView | undefined, ready: boolean, remember: (choice: { scope: BoardScope }) => void) {
  const { filters, setFilters } = useApp();
  const { teamMemberId } = useAuth();
  const applied = useRef<{ key: string; ids: string[]; settled: boolean } | null>(null);
  const key = JSON.stringify([projectId, teamMemberId, url, saved?.id]);
  const keep = useRef(remember);
  useEffect(() => { keep.current = remember; });
  // Apply a link to the shared task filter before paint. Returning to the tab
  // or receiving a newer settings revision must not interrupt edits in progress.
  useLayoutEffect(() => {
    if (!ready || key === applied.current?.key) return;
    const startingScope = saved?.start.scope ?? scope ?? (teamMemberId ? legacyScope(teamMemberId, projectId, browserScope) : null);
    const assigneeIds = openingAssignees(teamMemberId, url, startingScope, saved?.filters.assigneeIds ?? []);
    applied.current = { key, ids: assigneeIds, settled: false };
    setFilters({ ...defaultFilters, ...saved?.filters, assigneeIds });
  }, [key, projectId, ready, saved, scope, setFilters, teamMemberId, url]);
  useEffect(() => {
    const visit = applied.current;
    if (!ready || !teamMemberId || !visit || visit.key !== key || saved) return;
    // Wait for the store to reflect the opening filter. A link by itself
    // must never become a remembered choice.
    if (!visit.settled) {
      if (filters.assigneeIds === visit.ids) visit.settled = true;
      return;
    }
    if (visit.ids === filters.assigneeIds) return;
    visit.ids = filters.assigneeIds;
    const choice = scopeOfFilter(visit.ids, teamMemberId);
    if (choice) keep.current({ scope: choice });
    if (!scope) rememberScope(teamMemberId, projectId, visit.ids, writeSaved);
  }, [filters.assigneeIds, key, projectId, ready, saved, scope, teamMemberId]);
  return ready;
}
