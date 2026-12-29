import type { ReactNode } from 'react';

/**
 * Opens and closes to its content's own height, so what sits under it slides
 * instead of jumping. Closed, nothing inside can be focused or read out. The
 * button that opens it carries aria-expanded.
 */
export function Fold({ open, children, className = '' }: { open: boolean; children: ReactNode; className?: string }) {
  return (
    <div
      className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ${className}`}
      style={{ gridTemplateRows: open ? '1fr' : '0fr', opacity: open ? 1 : 0 }}
      inert={!open}
    >
      {/* Clipped, not hidden: a hidden box still scrolls sideways when something near its edge takes focus. */}
      <div className="min-h-0 min-w-0 overflow-clip">{children}</div>
    </div>
  );
}
