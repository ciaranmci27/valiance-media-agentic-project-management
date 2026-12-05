'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { guidesFor } from '@/components/guides/registry';
import { useGuideWorkspace } from '@/components/guides/use-guide-workspace';
import { useAuth } from '@/lib/auth-context';

/**
 * /guides is not a page: guides are one-off pages linked from the place each
 * explains (registry.ts, `home`). An old link here goes on to the place of the
 * first guide this person may read, or the dashboard when there is none.
 */
export default function GuidesRedirect() {
  const router = useRouter();
  const { access, loading } = useAuth();
  const { ready, workspace } = useGuideWorkspace();
  const target = loading || !access || !ready ? null : guidesFor(access, workspace)[0]?.home.href ?? '/dashboard';
  useEffect(() => {
    if (target) router.replace(target);
  }, [target, router]);
  return null;
}
