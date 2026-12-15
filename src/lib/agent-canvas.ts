export const AGENT_WIDTH = 248;
export const AGENT_HEIGHT = 128;
export type AgentPoint = { x: number; y: number };

const COLUMN = AGENT_WIDTH + 24;
const LEVEL = AGENT_HEIGHT + 56;
const ROW_COLUMNS = 4;

type Branch = {
  reports: Branch[];
  columns: number;
  levels: number;
  left: number;
  top: number;
  center: number;
};

/** Top-left card positions for the visible rows, in the chart's manager-first order. */
export function layoutAgents(nodes: readonly { id: string; orchestrator_id: string | null }[]): Map<string, AgentPoint> {
  const branches = new Map<string, Branch>();
  const roots: Branch[] = [];
  for (const { id, orchestrator_id } of nodes) {
    if (branches.has(id)) continue;
    // Link only to earlier rows. A hidden manager or a cycle starts a new tree.
    const manager = orchestrator_id === null ? undefined : branches.get(orchestrator_id);
    const branch: Branch = { reports: [], columns: 1, levels: 1, left: 0, top: 0, center: 0 };
    (manager?.reports ?? roots).push(branch);
    branches.set(id, branch);
  }

  // Measure from the leaves up, reserving one column per leaf. A manager
  // sits halfway between the first and last direct reports.
  for (const branch of [...branches.values()].reverse()) {
    const { reports } = branch;
    if (!reports.length) continue;
    branch.columns = 0;
    for (const report of reports) {
      report.left = branch.columns;
      branch.columns += report.columns;
      branch.levels = Math.max(branch.levels, report.levels + 1);
    }
    const last = reports[reports.length - 1];
    branch.center = (reports[0].center + last.left + last.center) / 2;
  }

  // Wrap whole trees, leaving a wide team intact on its own row.
  let column = 0;
  let row = 0;
  let bottom = 0;
  for (const root of roots) {
    if (column && column + root.columns > ROW_COLUMNS) {
      column = 0;
      row = bottom;
    }
    root.left = column;
    root.top = row;
    column += root.columns;
    bottom = Math.max(bottom, row + root.levels);
  }

  const points = new Map<string, AgentPoint>();
  for (const [id, branch] of branches) {
    points.set(id, { x: (branch.left + branch.center) * COLUMN, y: branch.top * LEVEL });
    for (const report of branch.reports) {
      report.left += branch.left;
      report.top = branch.top + 1;
    }
  }
  return points;
}
