'use client';

import { useEffect, useMemo, useState } from 'react';
import { Lightbulb } from 'lucide-react';
import { Card } from '@/components/ui/Card';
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
  const unavailable = failed || snoozes.failed;
  if (unavailable || loading || (snoozes.loading && !snoozes.data)) {
    return (
      <Card toolbar id="suggestions-title" title="Suggestions" icon={<Lightbulb />}
        action={!unavailable && <Bone className="h-9 w-20" />} bodyClassName="border-t border-white/[0.06]">
        {unavailable ? (
          <EmptyState variant="error" title="Could not load suggestions" description="Check your connection and try again."
            onRetry={() => { if (failed) void retryFailedLoads(); if (snoozes.failed) snoozes.reload(); }} />
        ) : (
          <Skeleton label="Loading suggestions" className="divide-y divide-white/[0.06]">
            <div className="bg-white/[0.04] px-4 py-2 lg:px-5"><Bone className="h-4 w-32" /></div>
            {[0, 1, 2].map(row => (
              <div key={row} className="flex flex-wrap items-center gap-3 px-4 py-3 lg:px-5">
                <Bone className="h-4 w-4" />
                <div className="min-w-0 flex-1 basis-60 space-y-2">
                  <Bone className="h-4 w-3/4 max-w-md" />
                  <Bone className="h-3 w-1/2 max-w-60" />
                </div>
                <Bone className="ml-auto h-7 w-52 max-w-full" />
              </div>
            ))}
          </Skeleton>
        )}
      </Card>
    );
  }

  const close = () => setSelection(current => current === selection ? null : current);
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
        <EditSuggestionModal key={target.id} suggestion={target} onClose={close} onSave={async updates => {
          const saved = await updateSuggestion(target.id, updates);
          if (saved) toast('success', 'Suggestion updated');
          return saved;
        }} />
      )}
      <DeclineSuggestionModal suggestion={selection?.action === 'decline' ? target ?? undefined : undefined} onClose={close} />
    </>
  );
}
