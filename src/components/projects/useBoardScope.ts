'use client';

import { useEffect, useRef } from 'react';
import { useApp, defaultFilters } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { boardLastChoiceKey, boardScopeKey, initialAssigneeFilter, isBoardScope, scopeOfFilter } from '@/lib/board-default';
import { readSaved, writeSaved } from '@/lib/use-remembered';

/**
 * Opens a project's task views on the right people's tasks (lib/board-default)
 * and remembers the person's own choice for this project: once the opening
 * filter is in place, every change they make to it that is exactly them, or
 * no one, is kept for next time. A link's filter is used, never remembered.
 * Replaces the page's filter reset, so it is the only one.
 */
export function useBoardScope(projectId: string, linkAssignee: string | null): void {
  const { filters, setFilters } = useApp();
  const { teamMemberId } = useAuth();
  // The ids the page opened with, then whether the person has had them.
  const opened = useRef<{ ids: string[]; settled: boolean } | null>(null);

  useEffect(() => {
    const saved = teamMemberId ? readSaved(boardScopeKey(teamMemberId, projectId), isBoardScope) : { found: false as const };
    const last = teamMemberId ? readSaved(boardLastChoiceKey(teamMemberId), isBoardScope) : { found: false as const };
    const ids = initialAssigneeFilter({
      memberId: teamMemberId, stored: saved.found ? saved.value : null, lastChoice: last.found ? last.value : null, url: linkAssignee,
    });
    opened.current = { ids, settled: false };
    setFilters({ ...defaultFilters, assigneeIds: ids });
    // Once per project and person; a later link change is a new visit only when the page reopens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, teamMemberId]);

  useEffect(() => {
    const state = opened.current;
    if (!state || !teamMemberId) return;
    if (!state.settled) {
      // The store holds the opening filter now; changes from here on are the person's.
      if (filters.assigneeIds === state.ids) state.settled = true;
      return;
    }
    const scope = scopeOfFilter(filters.assigneeIds, teamMemberId);
    if (scope) {
      writeSaved(boardScopeKey(teamMemberId, projectId), scope);
      writeSaved(boardLastChoiceKey(teamMemberId), scope);
    }
  }, [filters.assigneeIds, projectId, teamMemberId]);
}
