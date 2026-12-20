'use client';

import { useEffect } from 'react';
import { useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { warmReads } from '@/lib/query-cache';
import {
  aiBudgetsRead, aiBudgetUsageRead, aiServerReadFor, assistantSettingsReadFor, decidedQuestionsRead,
  myAssistantRead, mySnoozesRead, notificationsRead, scopedBriefRead, unreadNotificationsRead,
} from '@/lib/reads';
import { activityViewFrom, aiTabFrom, legacyNeedsHref, type AiHomeAccess, type AiTab, type ActivityView } from '@/lib/ai-home';
import { viewAccess, warmAgentDirectory } from '@/lib/use-ai-hub';

/**
 * Start only the requested view's first reads while the workspace is loading.
 * No second store or new gate. A slow answer never delays opening the page.
 * Runs and reports need the member timezone, which arrives with the store.
 */
export function AiEntryReads() {
  const { teamMemberId, access } = useAuth();
  const { isDemoMode } = useDemo();
  const query = useSearchParams();
  const tab = query.get('tab');
  const view = query.get('view');
  const task = query.get('task');
  useEffect(() => {
    if (!teamMemberId || access?.status !== 'active') return;
    const hash = window.location.hash.slice(1);
    if (legacyNeedsHref(tab, view, hash, task)) return;
    const allowed = viewAccess(access, false);
    const active = aiTabFrom(tab, allowed, view, hash);
    if (!active) return;
    // The sidebar and the personal card share this one answer.
    warmReads([myAssistantRead(isDemoMode)]);
    const activity = activityViewFrom(hash === 'agent-updates' || tab === 'updates' ? null : view, allowed);
    warmAiEntry(active, allowed, isDemoMode, activity);
  }, [teamMemberId, access, isDemoMode, tab, view, task]);
  return null;
}

/** The same key must be used on intent, initial entry and render. */
export function warmAiEntry(tab: AiTab, access: AiHomeAccess, demo: boolean, activity: ActivityView = 'updates') {
  if (!access[tab]) return;
  switch (tab) {
    case 'agents': return warmAgentDirectory(access, demo);
    case 'suggestions': return warmReads([mySnoozesRead(demo)]);
    case 'activity':
      if (activity === 'updates') return warmReads([notificationsRead('updates', demo, 'agents'), unreadNotificationsRead(demo, 'agents')]);
      if (activity === 'decided') return warmReads([decidedQuestionsRead(demo)]);
      return;
    case 'knowledge':
      if (!demo) warmReads([scopedBriefRead({ scope_type: 'workspace', scope_id: null })]);
      return;
    case 'budgets': return warmReads([aiBudgetsRead(demo), aiBudgetUsageRead(demo)]);
    case 'setup': return warmReads([assistantSettingsReadFor(demo), aiServerReadFor(demo)]);
  }
}
