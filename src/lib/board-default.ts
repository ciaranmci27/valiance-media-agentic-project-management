/**
 * Whose tasks a project's Tasks tab opens on. Everyone, Owners included,
 * opens on their own tasks. A person's own choice for the project (Mine or
 * Everyone) wins, then their last choice on any project, so picking Everyone
 * once makes it their default; a link that names the filter (?assignee=me,
 * ?assignee=all or member ids) wins over all of them.
 */
export type BoardScope = 'mine' | 'everyone';

export const BOARD_SCOPE_PARAM = 'assignee';

export function boardScopeKey(memberId: string, projectId: string): string {
  return `pm.board-scope.${memberId}.${projectId}`;
}

/** The person's last choice on any project: their default for projects they have not chosen on. */
export function boardLastChoiceKey(memberId: string): string {
  return `pm.board-scope.${memberId}`;
}

export function isBoardScope(value: unknown): value is BoardScope {
  return value === 'mine' || value === 'everyone';
}

/** The assignee filter a project's task views open with. */
export function initialAssigneeFilter({ memberId, stored, lastChoice, url }: {
  memberId: string | null;
  /** The person's choice for this project. */
  stored: BoardScope | null;
  /** The person's last choice on any project. */
  lastChoice: BoardScope | null;
  /** The link's ?assignee= value, when it has one. */
  url: string | null;
}): string[] {
  if (url !== null && url.trim() !== '') {
    const value = url.trim();
    if (value === 'all' || value === 'everyone') return [];
    if (value === 'me') return memberId ? [memberId] : [];
    return value.split(',').map((id) => id.trim()).filter(Boolean);
  }
  if (!memberId) return [];
  const scope = stored ?? lastChoice ?? 'mine';
  return scope === 'mine' ? [memberId] : [];
}

/** The choice to remember for a filter, or null when it is neither Mine nor Everyone. */
export function scopeOfFilter(assigneeIds: string[], memberId: string | null): BoardScope | null {
  if (assigneeIds.length === 0) return 'everyone';
  if (memberId && assigneeIds.length === 1 && assigneeIds[0] === memberId) return 'mine';
  return null;
}
