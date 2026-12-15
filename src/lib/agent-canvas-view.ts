import { AGENT_HEIGHT, AGENT_WIDTH, type AgentPoint } from './agent-canvas';

export type AgentView = AgentPoint & { scale: number };
export type Viewport = { width: number; height: number };
export type Arrangement = { tree: string; moves: Record<string, AgentPoint> };

export function isArrangement(value: unknown): value is Arrangement {
  if (!value || typeof value !== 'object' || !('tree' in value) || typeof value.tree !== 'string'
    || !('moves' in value) || !value.moves || typeof value.moves !== 'object' || Array.isArray(value.moves)) return false;
  return Object.values(value.moves).every((point) => point && [point.x, point.y].every((n) => Number.isFinite(n) && Math.abs(n) <= 1_000_000));
}

export function canPlaceAgent(points: Map<string, AgentPoint>, id: string, point: AgentPoint): boolean {
  for (const [other, p] of points) {
    if (other !== id && Math.abs(point.x - p.x) < AGENT_WIDTH + 8 && Math.abs(point.y - p.y) < AGENT_HEIGHT + 8) return false;
  }
  return true;
}

/** Keep the automatic layout when the team changes or an old arrangement would hide a node. */
export function positionAgents(base: Map<string, AgentPoint>, tree: string, saved: Arrangement | null) {
  if (!saved || saved.tree !== tree) return base;
  const result = new Map(base);
  for (const [id, point] of Object.entries(saved.moves)) if (base.has(id)) result.set(id, point);
  for (const id of Object.keys(saved.moves)) {
    if (base.has(id) && !canPlaceAgent(result, id, result.get(id)!)) return base;
  }
  return result;
}

export function agentBounds(points: Map<string, AgentPoint>) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const { x, y } of points.values()) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + AGENT_WIDTH);
    bottom = Math.max(bottom, y + AGENT_HEIGHT);
  }
  return points.size ? { left, top, right, bottom } : { left: 0, top: 0, right: AGENT_WIDTH, bottom: AGENT_HEIGHT };
}

export function fitAgents(bounds: ReturnType<typeof agentBounds>, size: Viewport): AgentView {
  const scale = Math.min(1, Math.max(1, size.width - 40) / (bounds.right - bounds.left),
    Math.max(1, size.height - 40) / (bounds.bottom - bounds.top));
  return {
    x: (size.width - (bounds.right + bounds.left) * scale) / 2,
    y: (size.height - (bounds.bottom + bounds.top) * scale) / 2,
    scale,
  };
}

/** Keep the point at the center of the viewport stationary while zooming. */
export function zoomAgents(view: AgentView, size: Viewport, scale: number): AgentView {
  return {
    x: size.width / 2 + (view.x - size.width / 2) * scale / view.scale,
    y: size.height / 2 + (view.y - size.height / 2) * scale / view.scale,
    scale,
  };
}
