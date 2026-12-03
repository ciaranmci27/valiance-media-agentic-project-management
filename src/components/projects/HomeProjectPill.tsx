'use client';

import { Home } from 'lucide-react';
import { Pill } from '@/components/ui/Pill';

/**
 * Marks the workspace's home project (Settings > Workspace > Projects)
 * beside its name: internal work that belongs to no client project.
 * Renders nothing for any other project.
 */
export function HomeProjectPill({ project, className }: { project: { is_home?: boolean | null }; className?: string }) {
  if (project.is_home !== true) return null;
  return <Pill tone="info" icon={<Home />} className={className}>Home</Pill>;
}
