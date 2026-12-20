import type { Project, TaskSuggestion } from '@/lib/types';

/**
 * Which agent suggestions a person reviews: every one in a project they
 * reach, from any agent (an auditing agent, inbox triage, an approval
 * policy). No project setting narrows it. The server returns only what the
 * viewer may see (suggestions.manage and project access); the viewer's own
 * project list is the same reach here, so a suggestion is never counted where
 * its project cannot be opened. My Tasks links to the same pending
 * suggestions that the person can open in AI Agents.
 */
export function suggestionsInReach<S extends Pick<TaskSuggestion, 'project_id'>>(
  suggestions: readonly S[],
  projects: readonly Pick<Project, 'id'>[],
): S[] {
  const reach = new Set(projects.map((p) => p.id));
  return suggestions.filter((s) => reach.has(s.project_id));
}

/** Keep a selected project removable after its last suggestion is snoozed.
 * Only resolve names from the viewer's current project list. */
export function reviewProjectOptions<P extends Pick<Project, 'id' | 'name'>>(
  projects: readonly P[],
  suggestions: readonly Pick<TaskSuggestion, 'id' | 'project_id'>[],
  hidden: ReadonlySet<string>,
  selected: readonly string[],
): P[] {
  const ids = new Set(selected);
  for (const row of suggestions) if (!hidden.has(row.id)) ids.add(row.project_id);
  return projects.filter(p => ids.has(p.id)).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The proposing agent answers an info request by appending to the description
 * with this exact marker (its plugin owns the format).
 */
export const INFO_ANSWER_MARKER = '\n\n--- Answer to info request ---';

/**
 * A suggestion's description and the agent's answer to an info request, split
 * on the marker; answer is null while the agent has not answered. The answer
 * carries "Asked: ..." then "Answer: ..."; only the answer text is kept.
 */
export function splitInfoAnswer(s: Pick<TaskSuggestion, 'description'>): { description: string; answer: string | null } {
  const description = s.description ?? '';
  const idx = description.indexOf(INFO_ANSWER_MARKER);
  if (idx === -1) return { description, answer: null };
  const raw = description.slice(idx + INFO_ANSWER_MARKER.length).trim();
  const answer = raw.replace(/^Asked:[\s\S]*?\nAnswer:\s*/, '').replace(/^Answer:\s*/, '');
  return { description: description.slice(0, idx).trimEnd(), answer };
}

/**
 * Whether a suggestion waits on its reviewer: pending, or an info request the
 * agent has answered (the ball is back with the person). An unanswered info
 * request waits on the agent, so it is not counted.
 */
export function awaitsReviewer(s: Pick<TaskSuggestion, 'status'> & Partial<Pick<TaskSuggestion, 'description'>>): boolean {
  if (s.status === 'pending') return true;
  return s.status === 'needs_info' && splitInfoAnswer({ description: s.description ?? '' }).answer !== null;
}

/** The suggestions in reach waiting on the reviewer, newest first. */
export function pendingSuggestionsInReach<S extends Pick<TaskSuggestion, 'project_id' | 'status' | 'created_at'> & Partial<Pick<TaskSuggestion, 'description'>>>(
  suggestions: readonly S[],
  projects: readonly Pick<Project, 'id'>[],
): S[] {
  return suggestionsInReach(suggestions, projects)
    .filter((s) => awaitsReviewer(s))
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
}

export type ReviewStatus = Exclude<TaskSuggestion['status'], 'needs_info'> | 'waiting';

function reviewStatus(s: TaskSuggestion): ReviewStatus {
  return s.status === 'needs_info' ? (awaitsReviewer(s) ? 'pending' : 'waiting') : s.status;
}

/** An empty selection includes all values for that filter. Keep actionable rows first. */
export function reviewSuggestions(
  reached: readonly TaskSuggestion[],
  hiddenIds: ReadonlySet<string>,
  statuses: readonly ReviewStatus[],
  projectIds: readonly string[],
): TaskSuggestion[] {
  const projects = new Set(projectIds);
  const rank: Record<ReviewStatus, number> = { pending: 0, waiting: 1, approved: 2, rejected: 2, declined: 2 };
  return reached.filter((s) => {
    if (hiddenIds.has(s.id) || (projects.size && !projects.has(s.project_id))) return false;
    return !statuses.length || statuses.includes(reviewStatus(s));
  }).sort((a, b) => rank[reviewStatus(a)] - rank[reviewStatus(b)] || Date.parse(b.created_at) - Date.parse(a.created_at));
}

/** The bulk preview and the write must agree, including when a bundle is partly selected. */
export function reviewSelection(filtered: readonly TaskSuggestion[], ids: ReadonlySet<string>) {
  const selected = filtered.filter((s) => ids.has(s.id) && awaitsReviewer(s));
  const groups = new Map<string, TaskSuggestion[]>();
  const singles: TaskSuggestion[] = [];
  for (const s of selected) {
    if (!s.bundle_key) {
      singles.push(s);
      continue;
    }
    const key = JSON.stringify([s.project_id, s.bundle_key]);
    const group = groups.get(key) ?? [];
    group.push(s);
    groups.set(key, group);
  }
  const bundleGroups: TaskSuggestion[][] = [];
  for (const members of groups.values()) {
    if (members.length > 1) bundleGroups.push(members);
    else singles.push(members[0]);
  }
  return { selected, bundleGroups, singles };
}
