/**
 * Retired agents on screens (20261204600000_retire_agent.sql): hidden from
 * AI Agents by default, listed on their own behind "Show retired". A
 * retired agent is suspended too, so pickers that leave suspended members
 * out (canBeAssignedInProject and the rest) leave it out already.
 */
export function splitRetired<T extends { retired_at?: string | null }>(nodes: T[]): { current: T[]; retired: T[] } {
  const current: T[] = [];
  const retired: T[] = [];
  for (const node of nodes) (node.retired_at ? retired : current).push(node);
  return { current, retired };
}
