'use client';

import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { isModuleEnabled } from '@/lib/access-control';
import { useRead } from '@/lib/query-cache';
import { myAssistantRead } from '@/lib/reads';
import type { GuideWorkspace } from '@/components/guides/registry';

/**
 * The workspace settings the guides' rules need beside the viewer's access
 * (registry.ts): whether assistants are on, from the person's own assistant
 * read (the one AI Agents and the sidebar share, so nothing extra loads).
 * Not ready while that read is on its way; a read that failed counts as off.
 * With the AI agents module off nothing is read: no assistant guide applies.
 */
export function useGuideWorkspace(enabled = true) {
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  const wanted = enabled && !!access && access.role !== 'agent' && !!teamMemberId && isModuleEnabled(access, 'agents');
  const read = useRead(wanted ? myAssistantRead(isDemoMode) : null);
  const view = read.data;
  return {
    ready: !wanted || !!view || read.failed,
    failed: wanted && !view && read.failed,
    reload: read.reload,
    workspace: { assistantsOn: !!view?.agents_on && !!view.enabled } satisfies GuideWorkspace,
  };
}
