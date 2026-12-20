'use client';

import { Card, type CardProps } from '@/components/ui/Card';
import { useFillHeight } from '@/lib/use-fill-height';

/** Keep the roster controls in view as the assistant and notices above it change. */
export function CompanyAgentsCard(props: Pick<CardProps, 'id' | 'icon' | 'description' | 'afterTitle' | 'action' | 'mobileActionRow' | 'children'>) {
  const { ref, style } = useFillHeight<HTMLDivElement>({ min: 400 });
  return (
    <div ref={ref} style={style} className="h-[var(--fill-h)]">
      <Card {...props} title="Company agents" fill bodyClassName="overflow-y-auto pb-1" />
    </div>
  );
}
