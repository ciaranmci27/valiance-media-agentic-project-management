'use client';

import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { Maximize, Minus, Move, Plus, RotateCcw } from 'lucide-react';
import { IconButton } from '@/components/ui/IconButton';
import { Button } from '@/components/ui/Button';
import { toast } from '@/components/ui/Toast';
import { useRemembered } from '@/lib/use-remembered';
import type { AgentTreeNode } from '@/lib/api/agent-hierarchy';
import { AGENT_HEIGHT, AGENT_WIDTH, layoutAgents, type AgentPoint } from '@/lib/agent-canvas';
import { agentBounds, canPlaceAgent, fitAgents, isArrangement, positionAgents, zoomAgents, type AgentView, type Arrangement } from '@/lib/agent-canvas-view';

type Drag = { pointer: number; start: AgentPoint; view: AgentView; agent?: string };
type MoveAgent = { id: string; point: AgentPoint };

function agentAt(target: EventTarget) {
  return target instanceof Element ? target.closest<HTMLElement>('[data-chart-agent]')?.dataset.chartAgent : undefined;
}

function connector(from: AgentPoint, to: AgentPoint) {
  // Enter the nearest exposed edge, even after someone puts a report beside or above its lead.
  const vertical = Math.abs(to.y - from.y) >= AGENT_HEIGHT;
  const dx = vertical ? 0 : Math.sign(to.x - from.x);
  const dy = vertical ? Math.sign(to.y - from.y) : 0;
  const x = from.x + AGENT_WIDTH * (1 + dx) / 2;
  const y = from.y + AGENT_HEIGHT * (1 + dy) / 2;
  const endX = to.x + AGENT_WIDTH * (1 - dx) / 2;
  const endY = to.y + AGENT_HEIGHT * (1 - dy) / 2;
  const midX = (x + endX) / 2, midY = (y + endY) / 2;
  const controls = vertical ? `${x} ${midY}, ${endX} ${midY}` : `${midX} ${y}, ${midX} ${endY}`;
  return (
    <g>
      <path d={`M ${x} ${y} C ${controls}, ${endX} ${endY}`} stroke="currentColor" strokeWidth={2} fill="none" markerEnd="url(#agent-report)" />
      <circle cx={x} cy={y} r={3} fill="currentColor" />
    </g>
  );
}

/** A personal arrangement of the existing team. Only the agent page can change who directs whom. */
export function AgentCanvas({ nodes, member, tree, filtered, renderAgent }: {
  nodes: AgentTreeNode[];
  member: string;
  tree: string;
  filtered: boolean;
  renderAgent: (node: AgentTreeNode) => ReactNode;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const dragged = useRef(false);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const measured = useRef(size);
  const [camera, setCamera] = useState<AgentView | null>(null);
  const [moving, setMoving] = useState<MoveAgent | null>(null);
  const [saved, save] = useRemembered<Arrangement | null>(`pm:agent-layout:${member}`, null, isArrangement);
  const automatic = useMemo(() => layoutAgents(nodes), [nodes]);
  const points = useMemo(() => positionAgents(automatic, tree, filtered ? null : saved), [automatic, tree, saved, filtered]);
  const bounds = useMemo(() => agentBounds(points), [points]);
  const fit = fitAgents(bounds, size);
  const first = points.get(nodes[0].id)!;
  // Start at reading size for a large team. Fit always shows the whole team.
  const fitsAcross = bounds.right - bounds.left <= size.width - 40;
  const view = camera ?? (fit.scale >= 0.7 ? fit : fitsAcross
    ? { scale: 1, x: (size.width - bounds.left - bounds.right) / 2, y: 24 - bounds.top }
    : { scale: 0.85, x: size.width / 2 - (first.x + AGENT_WIDTH / 2) * 0.85, y: 24 - first.y * 0.85 });
  const smallest = Math.min(fit.scale, 0.25);
  const zoom = (scale: number) => setCamera(zoomAgents(view, size, Math.max(smallest, Math.min(2, scale))));
  // Moving the drawing should not rerender every avatar or recompute its access rules.
  const faces = useMemo(() => nodes.map(renderAgent), [nodes, renderAgent]);

  // Pan, zoom and resize only change the outer transform. Rebuild paths and
  // node positions when the arrangement changes or a card itself moves.
  const drawing = useMemo(() => {
    const pointFor = (id: string) => moving?.id === id ? moving.point : points.get(id);
    const placeable = !moving || canPlaceAgent(points, moving.id, moving.point);
    return (
      <>
        <svg className="pointer-events-none absolute inset-0 size-full overflow-visible text-brand-500/80" aria-hidden="true">
          <defs>
            <marker id="agent-report" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" refX="8" refY="4" orient="auto">
              <path d="M0 0 L8 4 L0 8 Z" fill="currentColor" />
            </marker>
          </defs>
          {nodes.map((node) => {
            const parent = node.orchestrator_id && pointFor(node.orchestrator_id);
            return parent && <g key={node.id}>{connector(parent, pointFor(node.id)!)}</g>;
          })}
        </svg>
        {nodes.map((node, index) => {
          const point = pointFor(node.id)!;
          const active = moving?.id === node.id;
          return (
            <div key={node.id} data-chart-agent={node.id}
              className={`absolute rounded-xl border bg-surface-raised shadow-md transition-colors focus-within:ring-2 focus-within:ring-brand-500 ${active ? 'z-10 shadow-xl' : ''} ${active && !placeable ? 'border-red-400' : 'border-white/[0.12] hover:border-brand-500'}`}
              style={{ width: AGENT_WIDTH, height: AGENT_HEIGHT, left: point.x, top: point.y }}>
              {faces[index]}
            </div>
          );
        })}
      </>
    );
  }, [faces, moving, nodes, points]);

  useLayoutEffect(() => {
    const element = viewport.current!;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = element;
      if (!width || !height || (width === measured.current.width && height === measured.current.height)) return;
      measured.current = { width, height };
      setSize(measured.current);
      setCamera(null);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const place = (id: string, point: AgentPoint) => {
    if (!canPlaceAgent(points, id, point)) {
      toast('error', 'Leave space between agents.');
      return;
    }
    const moves = points === automatic ? {} : saved?.moves;
    save({ tree, moves: { ...moves, [id]: point } });
    reveal(point);
  };

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (!e.isPrimary || e.button !== 0 || e.metaKey || e.ctrlKey) return;
    dragged.current = false;
    const target = e.target as Element;
    if (target.closest('[data-chart-action]')) return;
    const agent = filtered ? undefined : agentAt(target);
    drag.current = { pointer: e.pointerId, start: { x: e.clientX, y: e.clientY }, agent, view };
    // Keep a tap on the profile link. Capture guarantees release even when the drag ends outside.
    (target.closest('a') ?? e.currentTarget).setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (!active || active.pointer !== e.pointerId) return;
    const dx = e.clientX - active.start.x;
    const dy = e.clientY - active.start.y;
    if (!dragged.current && Math.hypot(dx, dy) < 6) return;
    dragged.current = true;
    const base = active.view;
    if (active.agent) {
      const initial = points.get(active.agent)!;
      setCamera(base);
      setMoving({ id: active.agent, point: {
        x: Math.round(initial.x + dx / base.scale),
        y: Math.round(initial.y + dy / base.scale),
      } });
    } else {
      setCamera({ ...base, x: base.x + dx, y: base.y + dy });
    }
  };
  const finish = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer !== e.pointerId) return;
    if (moving && e.type === 'pointerup') place(moving.id, moving.point);
    drag.current = null;
    setMoving(null);
  };

  const reveal = (point: AgentPoint) => {
    const x = point.x * view.scale + view.x;
    const y = point.y * view.scale + view.y;
    if (x < 0 || x + AGENT_WIDTH * view.scale > size.width || y < 0 || y + AGENT_HEIGHT * view.scale > size.height) {
      setCamera({ scale: view.scale, x: size.width / 2 - (point.x + AGENT_WIDTH / 2) * view.scale,
        y: size.height / 2 - (point.y + AGENT_HEIGHT / 2) * view.scale });
    }
  };
  const keyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const dx = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
    const dy = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
    if (!dx && !dy) return;
    e.preventDefault();
    const id = agentAt(e.target);
    if (id && !filtered && (e.target as Element).closest('a')?.hasAttribute('data-agent-profile')) {
      const previous = points.get(id)!;
      const point = { x: previous.x + dx * 12, y: previous.y + dy * 12 };
      setCamera(view);
      place(id, point);
    } else {
      setCamera({ ...view, x: view.x - dx * 48, y: view.y - dy * 48 });
    }
  };

  return (
    <div className="relative flex flex-1 flex-col border-t border-white/[0.06] bg-surface/50">
      <p id="agent-canvas-help" className="sr-only">
        Use arrow keys on the canvas to pan. Press Tab to reach an agent and Enter to open it.
        {!filtered && ' Drag an agent or use arrow keys on its link to move it in your view only.'}
      </p>
      <div ref={viewport} role="region" aria-label="Agent org chart" aria-describedby="agent-canvas-help" tabIndex={0}
        className="relative min-h-56 flex-1 touch-none cursor-grab select-none overflow-clip focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 active:cursor-grabbing"
        style={{
          backgroundImage: 'radial-gradient(rgba(var(--ink), 0.12) 1px, transparent 1px)',
          backgroundSize: '20px 20px', backgroundPosition: `${view.x}px ${view.y}px`,
        }}
        onPointerDown={down} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
        onDragStart={(e) => e.preventDefault()}
        onClickCapture={(e) => {
          if (e.detail && dragged.current) { e.preventDefault(); e.stopPropagation(); dragged.current = false; }
        }}
        onKeyDown={keyDown}
        onFocusCapture={(e) => {
          const id = agentAt(e.target);
          if (id && e.target.matches(':focus-visible')) reveal(points.get(id)!);
        }}
      >
        <div className="absolute inset-0 origin-top-left" style={{
          visibility: size.width ? 'visible' : 'hidden',
          transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
        }}>
          {drawing}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 pb-3 pl-4 pr-[var(--fab-clear,1rem)] pt-1 lg:pl-5 lg:pr-[var(--fab-clear,1.25rem)]">
        <span className="mr-auto hidden items-center gap-2 text-xs text-zinc-400 sm:flex">
          <Move size={14} aria-hidden="true" />{filtered ? 'Clear search to arrange agents.' : 'Drag agents to arrange your view.'}
        </span>
        {!filtered && saved?.tree === tree && (
          <IconButton icon={<RotateCcw />} label="Reset agent positions" onClick={() => { save(null); setCamera(null); }} />
        )}
        <div className="flex items-center gap-0.5 rounded-lg border border-white/[0.08] bg-surface-raised p-0.5 shadow-sm">
          <IconButton label="Zoom out" icon={<Minus />} disabled={view.scale <= smallest} onClick={() => zoom(view.scale / 1.25)} />
          <Button size="sm" variant="ghost" className="tabular-nums" aria-label="Reset zoom to 100%" onClick={() => zoom(1)}>{Math.round(view.scale * 100)}%</Button>
          <IconButton label="Zoom in" icon={<Plus />} disabled={view.scale >= 2} onClick={() => zoom(view.scale * 1.25)} />
          <IconButton label="Fit all agents" icon={<Maximize />} onClick={() => setCamera(fit)} />
        </div>
      </div>
    </div>
  );
}
