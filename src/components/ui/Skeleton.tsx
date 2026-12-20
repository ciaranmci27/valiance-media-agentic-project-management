import type { CSSProperties, ReactNode } from 'react';

/** One placeholder bar in a skeleton; size and shape it with classes. */
export function Bone({ className = '' }: { className?: string }) {
  return <span aria-hidden="true" className={`block rounded bg-white/[0.06] motion-safe:animate-pulse ${className}`} />;
}

/**
 * A loading placeholder shaped like what it stands in for, so nothing jumps
 * when the content lands. Readers hear the label once instead of the bones.
 */
export function Skeleton({ label, className, style, children }: { label: string; className?: string; style?: CSSProperties; children: ReactNode }) {
  return (
    <div role="status" aria-label={label} aria-busy="true" className={className} style={style}>
      {children}
    </div>
  );
}

type RowProps = {
  label: string;
  rows?: number;
  leading?: 'avatar' | 'icon' | 'check';
  detail?: boolean;
  action?: boolean;
  className?: string;
};

const leadingStyles = {
  avatar: 'h-8 w-8 rounded-full',
  icon: 'h-8 w-8 rounded-lg',
  check: 'h-4 w-4',
};

/** Full-width list rows. Keep the card, heading and usable actions mounted around them. */
export function SkeletonRows({ label, rows = 3, leading, detail = true, action, className = '' }: RowProps) {
  return (
    <Skeleton label={label} className={`divide-y divide-white/[0.06] ${className}`}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex min-w-0 items-center gap-3 px-4 py-3 lg:px-5" aria-hidden="true">
          {leading && <Bone className={`shrink-0 ${leadingStyles[leading]}`} />}
          <div className="min-w-0 flex-1 space-y-2 py-0.5">
            <Bone className="h-3.5 w-2/3 max-w-48" />
            {detail && <Bone className="h-3 w-5/6 max-w-xs" />}
          </div>
          {action && <Bone className="h-7 w-16 shrink-0 rounded-lg" />}
        </div>
      ))}
    </Skeleton>
  );
}
