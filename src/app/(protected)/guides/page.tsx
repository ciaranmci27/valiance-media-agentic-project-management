'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Skeleton, Bone } from '@/components/projects/TabLayout';
import { guidesFor, needsGuideWorkspace } from '@/components/guides/registry';
import { useGuideWorkspace } from '@/components/guides/use-guide-workspace';
import { EmptyState } from '@/components/ui/EmptyState';
import { useAuth } from '@/lib/auth-context';

/**
 * /guides is not a page: guides are one-off pages linked from the place each
 * explains (registry.ts, `home`). An old link here goes on to the place of the
 * first guide this person may read, or the dashboard when there is none.
 */
export default function GuidesRedirect() {
  const router = useRouter();
  const { access, loading } = useAuth();
  const { ready, workspace, failed, reload } = useGuideWorkspace(needsGuideWorkspace(access));
  const target = loading || !access || !ready || failed ? null : guidesFor(access, workspace)[0]?.home.href ?? '/dashboard';
  useEffect(() => {
    if (target) router.replace(target);
  }, [target, router]);
  if (failed) return <EmptyState variant="error" title="Couldn’t load the guide" description="Check your connection and try again." onRetry={reload} />;
  return <Skeleton label="Opening the guide destination" className="p-4 lg:p-6"><Bone className="h-36 rounded-xl" /></Skeleton>;
}
