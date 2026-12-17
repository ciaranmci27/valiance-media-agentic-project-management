'use client';

import { useEffect, useMemo, useState } from 'react';
import { useApp } from '@/lib/store';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { mySnoozesRead } from '@/lib/reads';
import { nextSnoozeWake } from '@/lib/notifications';
import { useNeedsYouActions } from '@/lib/needs-you-actions';
import { suggestionsInReach } from '@/lib/suggestion-reach';
import { ApproveModal } from '@/components/agent/ApproveModal';
import { DeclineSuggestionModal } from '@/components/agent/DeclineSuggestionModal';
import { EditSuggestionModal } from '@/components/agent/EditSuggestionModal';
import { ReviewQueue } from '@/components/agent/ReviewQueue';
import { Bone, Skeleton } from '@/components/projects/TabLayout';
import { EmptyState } from '@/components/ui/EmptyState';
import { toast } from '@/components/ui/Toast';

type Selection = { action: 'approve' | 'edit' | 'decline'; id: string };

/** One review list for individual suggestions and bundles. Recheck the selection against live project access. */
export function SuggestionsTab() {
  const { isDemoMode } = useDemo();
  const { taskSuggestions, projects, updateSuggestion, loadErrors, retryFailedLoads, loading } = useApp();
  const actions = useNeedsYouActions();
  const snoozes = useRead(mySnoozesRead(isDemoMode));
  const [now, setNow] = useState(() => Date.now());
  const [selection, setSelection] = useState<Selection | null>(null);
  const hiddenIds = useMemo(() => new Set((snoozes.data ?? [])
    .filter(s => s.item_kind === 'suggestion' && Date.parse(s.until) > now).map(s => s.item_id)), [snoozes.data, now]);
  useEffect(() => {
    const wake = nextSnoozeWake(snoozes.data ?? [], now);
    if (wake === null) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(2 ** 31 - 1, Math.max(0, wake - Date.now()) + 50));
    return () => window.clearTimeout(timer);
  }, [now, snoozes.data]);

  const failed = loadErrors.some(key => key === 'suggestions' || key === 'projects');
  const target = selection && suggestionsInReach(taskSuggestions, projects)
    .find(s => s.id === selection.id && !hiddenIds.has(s.id) && (s.status === 'pending' || s.status === 'needs_info'));
  if (selection && (!target || failed || snoozes.failed)) setSelection(null);
  if (failed || snoozes.failed) {
    return <EmptyState framed variant="error" title="Could not load suggestions" description="Check your connection and try again."
      onRetry={() => { if (failed) void retryFailedLoads(); if (snoozes.failed) snoozes.reload(); }} />;
  }
  if (loading || (snoozes.loading && !snoozes.data)) {
    return <Skeleton label="Loading suggestions"><Bone className="h-40 w-full" /></Skeleton>;
  }

  const close = () => setSelection(null);
  return (
    <>
      <ReviewQueue hiddenIds={hiddenIds} onApprove={id => setSelection({ action: 'approve', id })}
        onEdit={id => setSelection({ action: 'edit', id })} onDecline={id => setSelection({ action: 'decline', id })} />
      {target && selection?.action === 'approve' && (
        <ApproveModal suggestion={target} onClose={close} onApprove={async overrides => {
          close();
          const outcome = await actions.acceptSuggestion(target.id, overrides);
          if (outcome.status === 'done') toast('success', 'Approved, task created');
        }} />
      )}
      {target && selection?.action === 'edit' && (
        <EditSuggestionModal suggestion={target} onClose={close} onSave={async updates => {
          close();
          if (await updateSuggestion(target.id, updates)) toast('success', 'Suggestion updated');
        }} />
      )}
      <DeclineSuggestionModal suggestion={selection?.action === 'decline' ? target ?? undefined : undefined} onClose={close} />
    </>
  );
}
